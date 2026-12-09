// The `mongo` section of jig.json: where each environment's database is, how to reach it, and what may be seen there. Jig
// checks the section with `validateMongoSection` when it reads it, so the rest of the connector reads settings that are valid.
// The check is of the section's shape only: what depends on the kind of an environment (production reads only what an
// allow list names, runs no server-side JavaScript and is reached with TLS) is checked when a call is made, from the kind
// Jig gives then. Nothing here touches the network or a secret store.
import { createAccess, readAllow, readDeny, readReference } from "./access.ts";
import type { Access, AccessRules } from "./access.ts";
import { CONNECTION_FIELDS, checkConnection } from "./connection.ts";
import type { Connection } from "./settings-types.ts";
import { InputError, isObject, shortList, shown } from "./values.ts";

export type { Connection, HostPort, ParsedUri, Route, SshRoute, TunnelRoute } from "./settings-types.ts";

export interface MongoSettings {
    /**
     * Every connection, by `connectionKey`: the Jig environment name, or `environment/cluster` for an environment that has
     * several. A Map, so that a name such as `constructor` is only ever a name.
     */
    connections: ReadonlyMap<string, Connection>;
    /** The cluster names of each environment that has several connections, in the order they were written. */
    clusters: ReadonlyMap<string, readonly string[]>;
    /** What was configured, by `connectionKey`. Defaults are applied when a call is made (see accessFor). */
    access: ReadonlyMap<string, AccessRules>;
}

/** The key of a connection: its environment, or `environment/cluster` when the environment has several. Neither name can hold a slash. */
export function connectionKey(environment: string, cluster?: string): string {
    return cluster === undefined ? environment : `${environment}/${cluster}`;
}

/** The environments that have a connection, each once. */
export function environmentsOf(settings: MongoSettings): string[] {
    return [...new Set([...settings.connections.values()].map((connection) => connection.environment))];
}

const SECTION_FIELDS: ReadonlySet<string> = new Set(["connections", "access"]);
const ACCESS_FIELDS: ReadonlySet<string> = new Set(["deny", "allow", "javascript"]);
/** A cluster name is also a key beside a connection's own fields and an access list's, so it cannot be one of those. */
export const CLUSTER_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
const MAX_CLUSTERS = 10;
const ENVIRONMENT_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const MAX_CONNECTIONS = 20;

/** Whether the value of an environment names connections of its own (`{ orders: {...}, billing: {...} }`) and not one connection. */
function isNamedConnections(value: unknown): value is Record<string, unknown> {
    return (
        isObject(value) &&
        Object.keys(value).length > 0 &&
        !Object.keys(value).some((key) => CONNECTION_FIELDS.has(key))
    );
}

function checkAccess(environment: string, raw: unknown, errors: string[], cluster?: string): AccessRules | undefined {
    const at = `mongo.access.${environment}${cluster === undefined ? "" : `.${cluster}`}`;
    if (!isObject(raw)) {
        errors.push(`${at}: must be { "deny": [...] } or { "allow": { "db.collection": ["field"] } }`);
        return undefined;
    }
    const before = errors.length;
    for (const key of Object.keys(raw)) if (!ACCESS_FIELDS.has(key)) errors.push(`${at}.${key}: unknown field`);
    let javascript = false;
    if (raw.javascript !== undefined) {
        if (typeof raw.javascript !== "boolean") errors.push(`${at}.javascript: must be true or false`);
        else javascript = raw.javascript;
    }
    if ("deny" in raw && "allow" in raw) {
        errors.push(`${at}: use deny or allow, not both`);
        return undefined;
    }
    if ("allow" in raw) {
        const allow = readAllow(raw.allow, `${at}.allow`, errors);
        if (errors.length > before || allow === undefined) return undefined;
        return { mode: "allow", allow, reference: readReference(raw.allow), javascript };
    }
    const deny =
        "deny" in raw
            ? readDeny(raw.deny, `${at}.deny`, errors)
            : { databases: new Set<string>(), collections: new Set<string>(), fields: [] };
    return errors.length > before || deny === undefined ? undefined : { mode: "deny", deny, javascript };
}

/** One environment of `connections`: one connection, or several by name. */
function readEnvironment(
    name: string,
    value: unknown,
    connections: Map<string, Connection>,
    clusters: Map<string, string[]>,
    errors: string[],
): void {
    if (!ENVIRONMENT_NAME.test(name)) {
        errors.push(
            `mongo.connections: ${shown(name, 30)} is not an environment name (letters, digits, - and _, starting with a letter)`,
        );
    } else if (name === "local" || name === "external") {
        // Writes to these are not asked about as writes to a test environment are, so a database is never one of them.
        errors.push(
            `mongo.connections.${name}: a database is a test or production environment; define one in jig.json "environments" and use its name`,
        );
    } else if (isNamedConnections(value)) {
        readClusters(name, value, connections, clusters, errors);
    } else {
        const connection = checkConnection(name, value, errors);
        if (connection !== undefined) connections.set(name, connection);
    }
}

function readConnections(raw: unknown, errors: string[]): Pick<MongoSettings, "connections" | "clusters"> {
    const connections = new Map<string, Connection>();
    const clusters = new Map<string, string[]>();
    if (!isObject(raw) || Object.keys(raw).length === 0 || Object.keys(raw).length > MAX_CONNECTIONS) {
        errors.push(
            `mongo.connections: required, 1 to ${MAX_CONNECTIONS} environments, each with one connection or several by name, ` +
                'such as { "staging": { "uri": "mongodb://db.staging.example.com:27017", ... } }',
        );
    } else {
        for (const [name, value] of Object.entries(raw)) readEnvironment(name, value, connections, clusters, errors);
    }
    return { connections, clusters };
}

function readAccessSection(raw: unknown, connections: unknown, errors: string[]): Map<string, AccessRules> {
    const access = new Map<string, AccessRules>();
    if (raw === undefined) return access;
    if (!isObject(raw)) {
        errors.push("mongo.access: must be an object by environment name");
        return access;
    }
    for (const [name, value] of Object.entries(raw)) {
        if (!isObject(connections) || !Object.hasOwn(connections, name)) {
            if (isObject(connections)) errors.push(`mongo.access.${name}: there is no connection with this name`);
            continue;
        }
        const named = connections[name];
        if (isNamedConnections(named)) {
            readClusterAccess(name, value, Object.keys(named), access, errors);
            continue;
        }
        const rules = checkAccess(name, value, errors);
        if (rules !== undefined) access.set(name, rules);
    }
    return access;
}

/**
 * Checks a raw `mongo` section and reads it. `errors` name their key; with any error there are no settings. A misspelt field
 * is an error and not a silent default.
 */
export function readMongo(raw: unknown): { settings?: MongoSettings; errors: string[] } {
    if (!isObject(raw)) return { errors: ["mongo: must be an object"] };
    const errors: string[] = [];
    for (const key of Object.keys(raw)) if (!SECTION_FIELDS.has(key)) errors.push(`mongo.${key}: unknown field`);
    const { connections, clusters } = readConnections(raw.connections, errors);
    const access = readAccessSection(raw.access, raw.connections, errors);
    if (errors.length > 0) return { errors };
    return { errors, settings: { connections, clusters, access } };
}

/** The connections an environment names one by one. They are kept under `environment/cluster`, and the names in the order written. */
function readClusters(
    environment: string,
    raw: Record<string, unknown>,
    connections: Map<string, Connection>,
    clusters: Map<string, string[]>,
    errors: string[],
): void {
    const names = Object.keys(raw);
    if (names.length > MAX_CLUSTERS) {
        errors.push(`mongo.connections.${environment}: at most ${MAX_CLUSTERS} connections by name`);
        return;
    }
    const found: string[] = [];
    for (const cluster of names) {
        if (!CLUSTER_NAME.test(cluster) || ACCESS_FIELDS.has(cluster)) {
            errors.push(
                `mongo.connections.${environment}: ${shown(cluster, 30)} is not a usable name for a connection ` +
                    "(letters, digits, - and _, starting with a letter or digit; not deny, allow or javascript)",
            );
            continue;
        }
        const connection = checkConnection(environment, raw[cluster], errors, cluster);
        if (connection === undefined) continue;
        connections.set(connectionKey(environment, cluster), connection);
        found.push(cluster);
    }
    clusters.set(environment, found);
}

/** The access rules of an environment that has several connections: one set per connection name, never one for all. */
function readClusterAccess(
    environment: string,
    raw: unknown,
    known: readonly string[],
    access: Map<string, AccessRules>,
    errors: string[],
): void {
    const at = `mongo.access.${environment}`;
    if (!isObject(raw)) {
        errors.push(
            `${at}: must be an object by connection name, such as { "${known[0] ?? "orders"}": { "deny": [...] } }`,
        );
        return;
    }
    for (const [cluster, value] of Object.entries(raw)) {
        if (ACCESS_FIELDS.has(cluster)) {
            errors.push(
                `${at}.${cluster}: ${environment} has several connections (${shortList(known)}), so give the rules for each by name`,
            );
        } else if (!known.includes(cluster)) {
            errors.push(`${at}.${shown(cluster, 30)}: there is no connection with this name in ${environment}`);
        } else {
            const rules = checkAccess(environment, value, errors, cluster);
            if (rules !== undefined) access.set(connectionKey(environment, cluster), rules);
        }
    }
}

/**
 * Where an object of yours replaces a company's whole, when a company plugin gives defaults for the section: the route
 * is an `ssh` forward or a company `tunnel`, never both, and merging two would name both.
 */
export const MONGO_REPLACE: readonly string[] = ["connections.*.via", "connections.*.*.via"];

/** The error messages for a raw section, for the section's check. An empty list means the section is valid. */
export function validateMongoSection(raw: unknown): string[] {
    return readMongo(raw).errors;
}

const parsed = new WeakMap<object, MongoSettings | undefined>();

/** The settings in a raw section, or undefined when it is absent or invalid. Read again only when the object changes. */
export function settingsOf(raw: unknown): MongoSettings | undefined {
    if (!isObject(raw)) return undefined;
    if (!parsed.has(raw)) parsed.set(raw, readMongo(raw).settings);
    return parsed.get(raw);
}

/**
 * The access rules for an environment (and, when it has several connections, one of them), with the defaults of its kind: a test
 * environment reads everything but what is denied, and production reads nothing until it is listed. In production a deny list
 * is refused, and server-side JavaScript is never on, whatever the section says.
 */
export function accessFor(settings: MongoSettings, environment: string, production: boolean, cluster?: string): Access {
    const configured = settings.access.get(connectionKey(environment, cluster));
    const where = cluster === undefined ? environment : `${environment}/${cluster}`;
    if (production) {
        if (configured !== undefined && configured.mode !== "allow") {
            throw new InputError(
                `${where} is production: mongo.access needs an allow list there ({ "allow": { "db.collection": ["field"] } }), not a deny list`,
            );
        }
        return createAccess({
            ...(configured ?? { mode: "allow", allow: new Map() }),
            javascript: false,
        } as AccessRules);
    }
    return createAccess(
        configured ?? {
            mode: "deny",
            deny: { databases: new Set(), collections: new Set(), fields: [] },
            javascript: false,
        },
    );
}
