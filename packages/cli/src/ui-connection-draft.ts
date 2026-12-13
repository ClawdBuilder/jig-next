// A change to a connection, applied to the text of the person's own `jig.json`. The page sends a draft: what one card's
// form holds. This turns it into the file as a save would leave it, or into the reasons it cannot. Nothing is written
// here, and no secret is read.
//
// What a draft can never do, whatever the page sends:
//   - touch a policy key (rules, classify, protectedPaths, secrets, locks, sandbox): the keys it may set are fixed per
//     connector, and the result is compared with the file as it was;
//   - change an environment that is defined: it may add a new one, with its kind, and nothing else;
//   - hold a secret: a credential is a reference, or the page's word that it is left as it is;
//   - hold a web address with a user or password in it;
//   - set, replace or delete what a company file locks.
import { isDeepStrictEqual } from "node:util";
import { lockOf } from "@clawdbuilder/jig-policy";
import type { LoadedPolicyConfig } from "@clawdbuilder/jig-policy";
import type { UiConnectionDraft, UiConnectionKind } from "@clawdbuilder/jig-ui";
import { holds, removeAt, rewrite, scanObject, setAt, styleOf } from "./json-text.ts";
import { isRecord, mergedSection } from "./settings.ts";
import { newGitProblem } from "./ui-connection-git.ts";
import {
    ACTIONS,
    cardId,
    CLUSTER_NAME,
    CONNECTION_FIELDS,
    ENVIRONMENT_NAME,
    getIn,
    HAS_USER_INFO,
    hasConnection,
    isCredentialPath,
    isKeep,
    isSecretReference,
    KINDS,
    MAX_CLUSTERS,
    parseCardId,
    sectionOf,
    sectionPaths,
    VALUE_KEYS,
} from "./ui-connection-shape.ts";

const MAX_NODES = 600;
const MAX_DEPTH = 8;
const MAX_TEXT = 2000;
const MAX_NEW_ENVIRONMENTS = 5;
const DRAFT_KEYS: ReadonlySet<string> = new Set([
    "id",
    "connector",
    "action",
    "environment",
    "newEnvironments",
    "values",
]);

export type Parsed = { draft: UiConnectionDraft } | { refusal: string };

const refuse = (refusal: string): { refusal: string } => ({ refusal });

// Reading what the page sent ---------------------------------------------------------------------------------------

/** The draft the page sent, or the plain reason it is not one. Whatever is returned holds nothing but the fields below. */
export function parseDraft(raw: unknown): Parsed {
    if (!isRecord(raw)) return refuse("The change was not understood.");
    for (const key of Object.keys(raw)) {
        if (!DRAFT_KEYS.has(key)) return refuse("The change was not understood.");
    }
    const { id, connector, action, environment, newEnvironments, values } = raw;
    const kind = KINDS.find((one) => one === connector);
    const what = ACTIONS.find((one) => one === action);
    if (kind === undefined || what === undefined) return refuse("The change was not understood.");
    if (!isRecord(values)) return refuse("The change was not understood.");

    if (environment !== undefined && (kind !== "mongo" || typeof environment !== "string")) {
        return refuse("The change was not understood.");
    }
    if (kind === "mongo") {
        if (typeof environment !== "string" || !ENVIRONMENT_NAME.test(environment)) {
            return refuse(
                "A Mongo connection needs the name of its environment: letters, digits, - and _, starting with a letter.",
            );
        }
        if (environment === "local" || environment === "external") {
            return refuse(
                "A database is a test or production environment. Name one defined in jig.json, or add a new one.",
            );
        }
    }
    const canonical = cardId(kind, typeof environment === "string" ? environment : undefined);
    if (what === "add") {
        if (id !== undefined) return refuse("The change was not understood.");
    } else if (id !== canonical || parseCardId(canonical) === undefined) {
        return refuse("That is not the connection the change is for.");
    }

    const added: { name: string; kind: "test" | "production" }[] = [];
    if (newEnvironments !== undefined) {
        if (!Array.isArray(newEnvironments) || newEnvironments.length > MAX_NEW_ENVIRONMENTS) {
            return refuse("The change was not understood.");
        }
        for (const one of newEnvironments) {
            if (!isRecord(one) || Object.keys(one).some((key) => key !== "name" && key !== "kind")) {
                return refuse("The change was not understood.");
            }
            if (typeof one.name !== "string" || !ENVIRONMENT_NAME.test(one.name)) {
                return refuse("A new environment's name uses letters, digits, - and _, and starts with a letter.");
            }
            if (one.kind !== "test" && one.kind !== "production") {
                return refuse("A new environment is a test or a production environment.");
            }
            if (added.some((other) => other.name === one.name)) return refuse("An environment is named twice.");
            added.push({ name: one.name, kind: one.kind });
        }
    }
    const shown = valueProblems(values, kind);
    if (shown.length > 0) return refuse(shown[0] as string);
    return {
        draft: {
            ...(typeof id === "string" ? { id } : {}),
            connector: kind,
            action: what,
            ...(typeof environment === "string" ? { environment } : {}),
            ...(added.length === 0 ? {} : { newEnvironments: added }),
            values: values as Record<string, unknown>,
        },
    };
}

/** The first things wrong with the values themselves, whatever the connector: shape limits, secrets and addresses. */
function valueProblems(values: Record<string, unknown>, kind: UiConnectionKind): string[] {
    const problems: string[] = [];
    const allowed = VALUE_KEYS[kind];
    for (const key of Object.keys(values)) {
        if (!allowed.includes(key)) {
            problems.push(`The form does not cover "${key.slice(0, 40)}". Change it in jig.json by hand.`);
        }
    }
    let nodes = 0;
    const walk = (value: unknown, path: string[]): void => {
        if (problems.length > 0) return;
        const where = [sectionOf(kind), ...path].join(".");
        if (++nodes > MAX_NODES || path.length > MAX_DEPTH) {
            problems.push("The change is too large for the form. Change it in jig.json by hand.");
            return;
        }
        if (path.some((key) => key === "__proto__")) {
            problems.push(`${where}: is not a name the form can write.`);
            return;
        }
        // The git section holds no credential: a remote that ends in "token" is a name.
        const credential = kind !== "git" && isCredentialPath(path);
        if (isKeep(value)) {
            if (!credential) problems.push(`${where}: is not a credential, so it has nothing to keep.`);
            return;
        }
        if (typeof value === "string") {
            if (value.length > MAX_TEXT || /\p{Cc}/u.test(value)) {
                problems.push(`${where}: is too long or holds a control character.`);
            } else if (HAS_USER_INFO.test(value)) {
                problems.push(
                    `${where}: must not hold a user name or password in the address. Put the sign-in in a reference.`,
                );
            } else if (credential && value !== "" && !isSecretReference(value)) {
                // Not repeated: it may be the secret itself.
                problems.push(`${where}: must be a secret reference such as pass:work/token, never the value itself.`);
            }
        } else if (credential && value !== null && value !== undefined) {
            problems.push(`${where}: must be a secret reference such as pass:work/token.`);
        } else if (Array.isArray(value)) {
            for (const [index, one] of value.entries()) walk(one, [...path, String(index)]);
        } else if (isRecord(value)) {
            for (const [key, one] of Object.entries(value)) walk(one, [...path, key]);
        } else if (value !== null && typeof value !== "number" && typeof value !== "boolean") {
            problems.push(`${where}: is not a value the form can write.`);
        }
    };
    for (const [key, value] of Object.entries(values)) if (allowed.includes(key)) walk(value, [key]);
    return problems;
}

// Editing the object ------------------------------------------------------------------------------------------------

/** Sets the value at a path, making the objects on the way. A key such as `__proto__` is only ever a key. */
function setIn(root: Record<string, unknown>, path: readonly string[], value: unknown): void {
    let here = root;
    for (const key of path.slice(0, -1)) {
        const next = Object.hasOwn(here, key) ? here[key] : undefined;
        if (isRecord(next)) here = next;
        else {
            const made: Record<string, unknown> = {};
            Object.defineProperty(here, key, { value: made, enumerable: true, writable: true, configurable: true });
            here = made;
        }
    }
    const last = path.at(-1) as string;
    Object.defineProperty(here, last, { value, enumerable: true, writable: true, configurable: true });
}

function removeIn(root: Record<string, unknown>, path: readonly string[]): void {
    const parent = getIn(root, path.slice(0, -1));
    if (isRecord(parent)) delete parent[path.at(-1) as string];
}

/** Takes `path` out, and each object it leaves empty on the way up to (and not past) `stop`. */
function removeUp(root: Record<string, unknown>, path: readonly string[], stop: number): void {
    for (let length = path.length; length > stop; length--) {
        const at = path.slice(0, length);
        const here = getIn(root, at);
        if (length < path.length && !(isRecord(here) && Object.keys(here).length === 0)) return;
        removeIn(root, at);
    }
}

type Op = { remove: true; path: string[] } | { remove?: false; path: string[]; value: unknown };

/** The least that has to change in the text to turn `before` into `after`: a value that differs, a key that went. */
function opsBetween(before: unknown, after: unknown, path: string[] = []): Op[] {
    if (isDeepStrictEqual(before, after)) return [];
    if (isRecord(before) && isRecord(after)) {
        const ops: Op[] = [];
        for (const key of Object.keys(before))
            if (!Object.hasOwn(after, key)) ops.push({ remove: true, path: [...path, key] });
        for (const key of Object.keys(after)) {
            ops.push(...opsBetween(Object.hasOwn(before, key) ? before[key] : undefined, after[key], [...path, key]));
        }
        return ops;
    }
    return [{ path, value: after }];
}

/** Fills each `{ keep }` with what the file holds at the same place; undefined for one that has nothing to keep. */
function resolveKeeps(value: unknown, existing: unknown, missing: string[], path: string[]): unknown {
    if (isKeep(value)) {
        if (typeof existing === "string") return existing;
        missing.push(path.join("."));
        return undefined;
    }
    if (Array.isArray(value)) {
        return value.map((one, index) =>
            resolveKeeps(one, Array.isArray(existing) ? existing[index] : undefined, missing, [...path, String(index)]),
        );
    }
    if (isRecord(value)) {
        const out: Record<string, unknown> = {};
        for (const [key, one] of Object.entries(value)) {
            const kept = resolveKeeps(one, isRecord(existing) ? getIn(existing, [key]) : undefined, missing, [
                ...path,
                key,
            ]);
            Object.defineProperty(out, key, { value: kept, enumerable: true, writable: true, configurable: true });
        }
        return out;
    }
    return value;
}

// Applying a draft ---------------------------------------------------------------------------------------------------

export interface DraftBase {
    /** The person's own `jig.json`. */
    file: string;
    /** Its text as it is now; undefined when there is no file. */
    text: string | undefined;
    /** The settings as they are now, from the same moment. */
    jig: LoadedPolicyConfig;
}

export interface Applied {
    /** The file as a save would leave it. */
    text: string;
    /** The top-level keys of the file that change. */
    sections: string[];
    warnings: string[];
    /** The person's own section of this connector after the change, which a test of the draft reads; undefined when it goes. */
    section: unknown;
    /** The card's id. */
    connection: string;
}

export type Outcome = ({ ok: true } & Applied) | { ok: false; problems: string[] };

const failed = (...problems: string[]): Outcome => ({ ok: false, problems });

/** The top-level keys of a section's neighbours that a draft is allowed to change. */
function allowedKeys(section: string, added: boolean): ReadonlySet<string> {
    return new Set(["sections", section, ...(added ? ["environments"] : [])]);
}

/**
 * What changed between two own files, other than where a draft may write: the keys that differ, with `environments`
 * allowed to gain names and nothing else, and `sections` to change only its one section. Empty when all is as allowed.
 */
export function unexpectedChanges(
    before: Record<string, unknown>,
    after: Record<string, unknown>,
    section: string,
    environmentsAdded: boolean,
): string[] {
    const found: string[] = [];
    const allowed = allowedKeys(section, environmentsAdded);
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if (isDeepStrictEqual(getIn(before, [key]), getIn(after, [key]))) continue;
        if (!allowed.has(key)) found.push(key);
        else if (key === "environments") {
            const old = getIn(before, [key]);
            const now = getIn(after, [key]);
            const kept = isRecord(old) ? Object.entries(old) : [];
            if (!isRecord(now) || kept.some(([name, one]) => !isDeepStrictEqual(getIn(now, [name]), one)))
                found.push(key);
        } else if (key === "sections") {
            const old = getIn(before, [key]);
            const now = getIn(after, [key]);
            const names = new Set([...Object.keys(isRecord(old) ? old : {}), ...Object.keys(isRecord(now) ? now : {})]);
            for (const name of names) {
                if (name !== section && !isDeepStrictEqual(getIn(old, [name]), getIn(now, [name])))
                    found.push(`sections.${name}`);
            }
        }
    }
    return found;
}

/** Where the person's file holds a connector's section: at the top level, under `sections`, or not at all. */
function locate(own: Record<string, unknown>, section: string): "top" | "sections" | "none" | "both" {
    const top = Object.hasOwn(own, section);
    const under = isRecord(own.sections) && Object.hasOwn(own.sections, section);
    if (top && under) return "both";
    return top ? "top" : under ? "sections" : "none";
}

/** Whether the file keeps its connector sections under `sections`: it does when it has any there and none at the top. */
function usesSections(own: Record<string, unknown>): boolean {
    if (!isRecord(own.sections) || Object.keys(own.sections).length === 0) return false;
    return !KINDS.some((kind) => Object.hasOwn(own, kind));
}

const dotted = (path: readonly string[]): string => path.join(".");

/**
 * The first lock a change to the file runs into, as a plain line. Only what a change sets is held to a lock: taking out
 * what the person's own file holds can never break one, and is how a value written before the lock is put right.
 */
function lockProblem(
    locks: readonly string[],
    ops: readonly Op[],
    logical: (path: string[]) => string[],
): string | undefined {
    for (const op of ops) {
        if (op.remove === true) continue;
        const path = logical(op.path);
        const covering = lockOf(locks, path);
        if (covering !== undefined) return `"${covering}" is locked by a company file, so it cannot be changed here.`;
        for (const lock of locks) {
            const parts = lock.split(".");
            if (parts.length <= path.length || !path.every((key, index) => parts[index] === key)) continue;
            // The value replaces an object that holds the locked key, or brings one: either way it sets it.
            if (getIn(op.value, parts.slice(path.length)) !== undefined) {
                return `"${lock}" is locked by a company file, so a change to "${dotted(path)}" cannot be made here.`;
            }
        }
    }
    return undefined;
}

const NEW_TEST_WARNING = (name: string): string =>
    `The new environment "${name}" is a test environment: a write there asks you instead of being denied, and results are not masked for that name in any connector, not just this one.`;

/** Applies a draft to the person's file. */
export function applyDraft(
    draft: UiConnectionDraft,
    base: DraftBase,
    options: { allowUnchanged?: boolean } = {},
): Outcome {
    const { jig } = base;
    const section = sectionOf(draft.connector);
    const environment = draft.environment;
    const card = cardId(draft.connector, environment);

    // The person's own file, as an object.
    let own: Record<string, unknown> = {};
    if (base.text !== undefined && base.text.replace(/^\ufeff/u, "").trim() !== "") {
        if (scanObject(base.text.replace(/^\ufeff/u, "")) === undefined) {
            return failed(
                "Your jig.json is not one valid JSON object, so the page cannot change it. Fix it by hand first.",
            );
        }
        own = JSON.parse(base.text.replace(/^\ufeff/u, "")) as Record<string, unknown>;
    }
    const where = locate(own, section);
    if (where === "both") {
        return failed(
            `Your jig.json has "${section}" at the top level and under "sections". Keep one, by hand, first.`,
        );
    }
    const loc = where === "sections" || (where === "none" && usesSections(own)) ? ["sections", section] : [section];
    const logical = (path: string[]): string[] => (path[0] === "sections" ? path.slice(1) : path);
    if (where !== "none" && !isRecord(getIn(own, loc))) {
        return failed(
            `"${section}" in your jig.json is not an object, so the page cannot change it. Fix it by hand first.`,
        );
    }

    // Does the connection exist, and is it the person's?
    const merged = mergedSection(jig, section);
    const defined = hasConnection(draft.connector, merged, environment);
    const mine = hasConnection(draft.connector, getIn(own, loc), environment);
    if (draft.action === "add" && defined) {
        return failed("That connection exists already. Open it and choose Edit.");
    }
    if (draft.action === "edit" && !defined) return failed("There is no such connection to change.");
    if (draft.action === "remove" && !mine) {
        return failed(
            defined
                ? "This connection comes from a company file. It cannot be removed here."
                : "There is no such connection.",
        );
    }

    // Environments: new ones are added with their kind, and an environment that is defined is never changed.
    const known = new Set(jig.environments.list().map((one) => one.name));
    const added = draft.newEnvironments ?? [];
    for (const one of added) {
        if (known.has(one.name)) {
            return failed(
                `The environment "${one.name}" is defined already. Pick it instead; its kind is not changed here.`,
            );
        }
    }
    if (draft.connector === "mongo" && draft.action !== "remove" && environment !== undefined) {
        if (!known.has(environment) && !added.some((one) => one.name === environment)) {
            return failed(`The environment "${environment}" is not defined. Add it with a kind, or pick one that is.`);
        }
    }

    const warnings: string[] = [];
    for (const one of added) if (one.kind === "test") warnings.push(NEW_TEST_WARNING(one.name));
    if (draft.action === "remove") {
        warnings.push(
            draft.connector === "git"
                ? "Agents that start from now on are no longer held to your own git rules, such as commit messages and protected branches. A session that is running keeps them until it restarts."
                : "Every agent that starts from now on loses this connection. A session that is running keeps it until it restarts.",
        );
    }

    // Build the file as an object.
    const after = structuredClone(own);
    const paths = sectionPaths(draft.connector, environment);
    const missing: string[] = [];
    const prefix = (path: readonly string[]): string[] => [...loc, ...path];
    if (draft.action === "remove") {
        if (draft.connector === "mongo") {
            removeUp(after, prefix(paths.connection as string[]), loc.length - 1);
            removeIn(after, prefix(paths.access as string[]));
            const access = getIn(after, prefix(["access"]));
            if (isRecord(access) && Object.keys(access).length === 0) removeIn(after, prefix(["access"]));
            const rest = getIn(after, loc);
            if (isRecord(rest) && Object.keys(rest).length === 0) removeUp(after, [...loc], 0);
        } else {
            removeUp(after, [...loc], 0);
        }
    } else {
        if (draft.action === "add" && !requiredPresent(draft)) {
            return failed(requiredWords(draft.connector));
        }
        for (const [key, path] of Object.entries(paths)) {
            if (!Object.hasOwn(draft.values, key)) continue;
            const value = draft.values[key];
            const full = prefix(path);
            if (value === null || value === undefined) {
                if (getIn(after, full) !== undefined) removeIn(after, full);
                continue;
            }
            setIn(after, full, resolveKeeps(value, getIn(own, full), missing, [key]));
        }
        if (missing.length > 0) {
            return failed(`${missing[0]}: there is nothing in your jig.json to keep. Enter a secret reference.`);
        }
        const shapeProblem = connectionShapeProblem(draft, after, loc, jig);
        if (shapeProblem !== undefined) return failed(shapeProblem);
        // The git section is read by the hook that enforces it, so what is saved must be something it can read.
        const gitProblem =
            draft.connector === "git"
                ? newGitProblem(getIn(own, loc), getIn(after, loc), jig.sectionDefaults.git)
                : undefined;
        if (gitProblem !== undefined) return failed(gitProblem);
    }
    for (const one of added) {
        setIn(after, ["environments", one.name], { kind: one.kind });
    }
    const outside = unexpectedChanges(own, after, section, added.length > 0);
    if (outside.length > 0) return failed(`This change would touch "${outside[0]}", which the page does not change.`);

    // Locks, said in plain words (the result is checked again whole by loadPolicyConfig).
    const ops = opsBetween(own, after);
    const locked = lockProblem(jig.locks, ops, logical);
    if (locked !== undefined) return failed(locked);
    if (ops.length === 0) {
        // A save has nothing to write; a test of the connection as it stands is still a test.
        if (options.allowUnchanged !== true) return failed("Nothing changes: the settings already say this.");
        return {
            ok: true,
            text: base.text ?? rewrite(after, styleOf(base.text)),
            sections: [],
            warnings,
            section: getIn(after, loc),
            connection: card,
        };
    }

    // The same ops, spliced into the text; written again whole only when a splice did not give the same object.
    const style = styleOf(base.text);
    let text: string | undefined;
    if (base.text !== undefined && base.text.trim() !== "") {
        const bom = base.text.startsWith("\ufeff") ? "\ufeff" : "";
        let spliced: string | undefined = base.text.replace(/^\ufeff/u, "");
        for (const op of ops) {
            if (spliced === undefined) break;
            spliced = op.remove === true ? removeAt(spliced, op.path) : setAt(spliced, op.path, op.value, style);
        }
        if (spliced !== undefined && holds(spliced, after)) text = bom + spliced;
    }
    if (text === undefined) {
        text = rewrite(after, style);
        if (base.text !== undefined && base.text.trim() !== "") {
            warnings.push(
                "jig.json was written again with its own indentation and line endings. Spacing inside it may differ from before.",
            );
        }
    }
    const sections = [section, ...(added.length > 0 ? ["environments"] : [])];
    return { ok: true, text, sections, warnings, section: getIn(after, loc), connection: card };
}

function requiredPresent(draft: UiConnectionDraft): boolean {
    const has = (key: string): boolean => draft.values[key] !== undefined && draft.values[key] !== null;
    if (draft.connector === "jira") return has("site") && has("auth");
    if (draft.connector === "mongo") return has("connection");
    return draft.connector === "git" || has("backend");
}

const requiredWords = (kind: UiConnectionKind): string =>
    kind === "jira"
        ? "A Jira connection needs its site and a way to sign in."
        : kind === "mongo"
          ? "A Mongo connection needs an address, a user and a password."
          : "A log store needs its backend and a way to sign in.";

/**
 * What the form can check of a connection's shape without a connector: one connection or several by name, and the
 * same kind as the company's when it gave one. The connector says the rest, in a test.
 */
function connectionShapeProblem(
    draft: UiConnectionDraft,
    after: Record<string, unknown>,
    loc: readonly string[],
    jig: LoadedPolicyConfig,
): string | undefined {
    if (draft.connector !== "mongo" || draft.environment === undefined) return undefined;
    const at = [...loc, "connections", draft.environment];
    const mine = getIn(after, at);
    // A change that leaves the connection to the company's file has none of its own to look at.
    if (mine === undefined && isRecord(getIn(jig.sectionDefaults.mongo, ["connections", draft.environment]))) {
        return undefined;
    }
    if (!isRecord(mine)) return `The connection of "${draft.environment}" must be one connection, or several by name.`;
    const named = (value: Record<string, unknown>): boolean =>
        Object.keys(value).length > 0 && !Object.keys(value).some((key) => CONNECTION_FIELDS.has(key));
    if (named(mine)) {
        const names = Object.keys(mine);
        if (names.length > MAX_CLUSTERS) return `At most ${MAX_CLUSTERS} connections by name.`;
        const bad = names.find((name) => !CLUSTER_NAME.test(name) || ["deny", "allow", "javascript"].includes(name));
        if (bad !== undefined)
            return "A connection's name uses letters, digits, - and _, and is not deny, allow or javascript.";
        if (names.some((name) => !isRecord(mine[name])))
            return "Each connection by name holds its own address and sign-in.";
    }
    const theirs = getIn(jig.sectionDefaults.mongo, ["connections", draft.environment]);
    if (isRecord(theirs) && isRecord(mine) && named(theirs) !== named(mine)) {
        return (
            "The company's file defines this environment " +
            (named(theirs) ? "by name" : "as one connection") +
            ". Keep that form."
        );
    }
    return undefined;
}
