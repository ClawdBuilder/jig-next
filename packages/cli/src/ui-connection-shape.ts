// What the workbench's forms know about the three connectors' settings, written again here because the CLI may not import a
// connector: which keys of a section a form covers, where each sits in the person's `jig.json`, and which values are
// credentials. Only the shape is known. The connector's own check, in the gateway program, says whether the values are
// right: a draft is tested there, and a saved section is checked there each time it is read.
import { lockOf } from "@clawdbuilder/jig-policy";
import type { UiConnectionKind } from "@clawdbuilder/jig-ui";
import { isRecord, isSecretReference } from "./settings.ts";
import { looksLikeCredential } from "./ui-connections.ts";

export const KINDS: readonly UiConnectionKind[] = ["jira", "mongo", "logs", "git"];
export const ACTIONS = ["add", "edit", "remove"] as const;

/** A Jig environment's name, as the Mongo and Jira sections write one. */
export const ENVIRONMENT_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
/** The name of one of several connections of a Mongo environment. */
export const CLUSTER_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
/** What names one connection of an environment, as against several by name. */
export const CONNECTION_FIELDS: ReadonlySet<string> = new Set([
    "uri",
    "user",
    "password",
    "authSource",
    "tls",
    "requireIndex",
    "services",
    "via",
]);
export const MAX_CLUSTERS = 10;

/** The keys of `values` that each form covers. Every other key of a section stays as it is, and is a hand edit. */
export const VALUE_KEYS: Readonly<Record<UiConnectionKind, readonly string[]>> = {
    jira: ["site", "environment", "auth"],
    mongo: ["connection", "access"],
    logs: ["backend", "environments"],
    git: ["base", "protected", "ticketKeys", "branchName", "commitMessage", "prTitle", "accounts"],
};

/** The key of `jig.json` that a connector reads. */
export const sectionOf = (kind: UiConnectionKind): string => kind;

/** The id of a connection's card: `jira`, `logs`, `git`, `mongo:<environment>`. */
export const cardId = (kind: UiConnectionKind, environment?: string): string =>
    kind === "mongo" ? `mongo:${environment ?? ""}` : kind;

/** The kind and environment a card id names, or undefined when it is not one a form covers. */
export function parseCardId(id: string): { kind: UiConnectionKind; environment?: string } | undefined {
    if (id === "jira" || id === "logs" || id === "git") return { kind: id };
    const mongo = /^mongo:([A-Za-z][A-Za-z0-9_-]{0,39})$/.exec(id);
    return mongo === null ? undefined : { kind: "mongo", environment: mongo[1] as string };
}

/**
 * Where each key of `values` sits in the section, as keys from the section's root. A Mongo connection is under
 * `connections` and its read limits under `access`, both by the environment's name.
 */
export function sectionPaths(kind: UiConnectionKind, environment?: string): Record<string, string[]> {
    if (kind === "mongo") {
        return { connection: ["connections", environment ?? ""], access: ["access", environment ?? ""] };
    }
    if (kind === "jira") return { site: ["site"], environment: ["environment"], auth: ["auth"] };
    if (kind === "git") return Object.fromEntries(VALUE_KEYS.git.map((key) => [key, [key]]));
    return { backend: ["backend"], environments: ["environments"] };
}

// Credentials ------------------------------------------------------------------------------------------------------

/** Keys that hold a reference to a program that gives a token, though their names do not say credential. */
const REFERENCE_KEYS: ReadonlySet<string> = new Set(["oauth"]);

/** Whether a key path is one whose text must be a secret reference. */
export function isCredentialPath(path: readonly string[]): boolean {
    const last = path.findLast((one) => !/^\d+$/.test(one)) ?? "";
    return REFERENCE_KEYS.has(last) || looksLikeCredential(path);
}

/** What a form sends for a credential it did not show and does not change. */
export const KEEP = { keep: true } as const;

export const isKeep = (value: unknown): boolean =>
    isRecord(value) && Object.keys(value).length === 1 && value.keep === true;

export { isSecretReference };

/** A URL's user and password: the text of it that is a secret whatever the key says. */
export const HAS_USER_INFO = /[a-z][a-z0-9+.-]*:\/\/[^\s/?#]*@/i;
const WITHOUT_USER_INFO = /([a-z][a-z0-9+.-]*:\/\/)[^\s/?#]*@/gi;

/**
 * A value as a page may be given it: a credential that is not a reference is `KEEP`, and an address loses its user and
 * password. `path` is where the value sits, from the section's root.
 */
export function forPage(value: unknown, path: readonly string[]): unknown {
    if (typeof value === "string") {
        if (isCredentialPath(path) && value !== "" && !isSecretReference(value)) return { ...KEEP };
        return value.replace(WITHOUT_USER_INFO, "$1");
    }
    if (Array.isArray(value)) return value.map((one, index) => forPage(one, [...path, String(index)]));
    if (isRecord(value)) {
        return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, forPage(one, [...path, key])]));
    }
    return value;
}

// Locks ------------------------------------------------------------------------------------------------------------

/**
 * The locks of the company as paths into `values`, for the form to mark: a lock under a key a form covers is that key
 * and what is below it; a lock over a key (or the whole section) is the key itself, or, for the whole section, an empty
 * text. Dotted, like the settings page's paths.
 */
export function lockedValues(locks: readonly string[], kind: UiConnectionKind, environment?: string): string[] {
    const section = sectionOf(kind);
    const found = new Set<string>();
    for (const lock of locks) {
        const parts = lock.split(".");
        // A lock on the whole section locks the whole form, whatever else is locked.
        if (lockOf([lock], [section]) !== undefined) return [""];
        for (const [key, path] of Object.entries(sectionPaths(kind, environment))) {
            const full = [section, ...path];
            const inside = full.every((part, index) => parts[index] === part);
            if (parts.length >= full.length && inside) found.add([key, ...parts.slice(full.length)].join("."));
            else if (parts.length < full.length && parts.every((part, index) => full[index] === part)) found.add(key);
        }
    }
    return [...found].sort();
}

// Reading a section -----------------------------------------------------------------------------------------------

/** What `root` holds at `path`, through objects only; undefined when nothing is there. */
export function getIn(root: unknown, path: readonly string[]): unknown {
    let here = root;
    for (const key of path) {
        if (!isRecord(here) || !Object.hasOwn(here, key)) return undefined;
        here = here[key];
    }
    return here;
}

/** Whether a section's value holds the connection a card is for: Mongo's is by environment, the others' is the section. */
export function hasConnection(kind: UiConnectionKind, section: unknown, environment: string | undefined): boolean {
    if (!isRecord(section)) return false;
    if (kind === "mongo")
        return environment !== undefined && getIn(section, ["connections", environment]) !== undefined;
    return Object.keys(section).length > 0;
}
