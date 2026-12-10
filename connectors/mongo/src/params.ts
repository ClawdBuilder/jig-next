// The parameters of the `mongo` tool. One flat object, because several model providers reject a top-level union. ACTIONS says
// which parameters each action takes; the schema's action list (schema.ts), the usage lines in errors and the checks in
// parseCall all come from it, so they cannot drift apart.
import { COLLECTION_NAME, DATABASE_NAME } from "./access.ts";
import { checkExtended } from "./ejson.ts";
import { unknownAction } from "./messages.ts";
import { InputError, isObject, shown } from "./values.ts";
import type { Doc } from "./values.ts";

export type Param =
    | "environment"
    | "cluster"
    | "database"
    | "service"
    | "collection"
    | "filter"
    | "projection"
    | "sort"
    | "limit"
    | "maxTimeMS"
    | "field"
    | "pipeline"
    | "which"
    | "documents"
    | "update"
    | "replacement"
    | "operations"
    | "keys"
    | "options"
    | "name"
    | "verbosity";

interface ActionSpec {
    required: readonly Param[];
    optional: readonly Param[];
    /** What the action does to the database. */
    effect: "read" | "write";
}

const TARGET = ["environment", "database", "collection"] as const;

export const ACTIONS = {
    access: { required: ["environment"], optional: ["cluster"], effect: "read" },
    databases: { required: ["environment"], optional: ["maxTimeMS"], effect: "read" },
    collections: { required: ["environment", "database"], optional: ["maxTimeMS"], effect: "read" },
    schema: { required: TARGET, optional: ["filter", "limit", "maxTimeMS"], effect: "read" },
    stats: { required: ["environment", "database"], optional: ["collection", "maxTimeMS"], effect: "read" },
    indexes: { required: TARGET, optional: ["maxTimeMS"], effect: "read" },
    index_stats: { required: TARGET, optional: ["maxTimeMS"], effect: "read" },
    explain: {
        required: TARGET,
        optional: ["filter", "projection", "sort", "limit", "pipeline", "verbosity", "maxTimeMS"],
        effect: "read",
    },
    count: { required: TARGET, optional: ["filter", "maxTimeMS"], effect: "read" },
    find: { required: TARGET, optional: ["filter", "projection", "sort", "limit", "maxTimeMS"], effect: "read" },
    distinct: { required: [...TARGET, "field"], optional: ["filter", "limit", "maxTimeMS"], effect: "read" },
    sample: { required: TARGET, optional: ["filter", "projection", "limit", "maxTimeMS"], effect: "read" },
    aggregate: { required: [...TARGET, "pipeline"], optional: ["limit", "maxTimeMS"], effect: "read" },
    insert: { required: [...TARGET, "documents"], optional: ["limit", "maxTimeMS"], effect: "write" },
    update: {
        required: [...TARGET, "filter", "which"],
        optional: ["update", "pipeline", "limit", "maxTimeMS"],
        effect: "write",
    },
    replace: { required: [...TARGET, "filter", "replacement"], optional: ["maxTimeMS"], effect: "write" },
    delete: { required: [...TARGET, "filter", "which"], optional: ["limit", "maxTimeMS"], effect: "write" },
    bulk: { required: [...TARGET, "operations"], optional: ["limit", "maxTimeMS"], effect: "write" },
    create_index: { required: [...TARGET, "keys"], optional: ["options", "maxTimeMS"], effect: "write" },
    drop_index: { required: [...TARGET, "name"], optional: ["maxTimeMS"], effect: "write" },
} as const satisfies Record<string, ActionSpec>;

export type ActionName = keyof typeof ACTIONS;
export const ACTION_NAMES = Object.keys(ACTIONS) as ActionName[];

export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 2000;
export const DEFAULT_MAX_TIME_MS = 10_000;
export const MAX_MAX_TIME_MS = 60_000;
/** The most documents a `many` write may touch, unless `limit` raises it. */
export const WRITE_CAP = 1000;
const MAX_REQUEST_CHARACTERS = 256 * 1024;

/** Where a call acts, as a message says it: the environment, and the connection's name when the environment has several. */
export function placeOf(call: { environment: string; cluster?: string }): string {
    return call.cluster === undefined ? call.environment : `${call.environment}/${call.cluster}`;
}

export function isAction(value: unknown): value is ActionName {
    return typeof value === "string" && Object.hasOwn(ACTIONS, value);
}

/** `Usage: mongo find {environment, database, collection, filter?, ...}`; a parameter with `?` is optional. */
export function usage(action: ActionName): string {
    const { required, optional }: ActionSpec = ACTIONS[action];
    return `Usage: mongo ${action} {${[...required, ...optional.map((name) => `${name}?`)].join(", ")}}`;
}

/** A call whose shape was checked: what it needs is present, and each value has its type. What names refer to is checked later. */
export interface Call {
    action: ActionName;
    environment: string;
    /** Which of the environment's connections, when it has several. */
    cluster?: string;
    database?: string;
    /** A service name resolved to database before the call is planned. */
    service?: string;
    collection?: string;
    filter?: Doc;
    projection?: Doc;
    sort?: Doc;
    /** As given, or absent. */
    limit?: number;
    maxTimeMS: number;
    field?: string;
    pipeline?: Doc[];
    which?: "one" | "many";
    documents?: Doc[];
    update?: Doc;
    replacement?: Doc;
    operations?: Doc[];
    keys?: Doc;
    options?: Doc;
    name?: string;
    verbosity?: "queryPlanner" | "executionStats";
}

const TEXT_PARAMS: readonly Param[] = ["environment", "cluster", "database", "service", "collection", "field", "name"];
const OBJECT_PARAMS: readonly Param[] = ["filter", "projection", "sort", "update", "replacement", "keys", "options"];
const LIST_PARAMS: readonly Param[] = ["pipeline", "documents", "operations"];
const present = (value: unknown): boolean => value !== undefined && value !== null;

type Input = Readonly<Record<string, unknown>>;

/** The parameters an action takes, and refuses the ones it does not, the missing ones and a request that is too long. */
function checkAccepted(action: ActionName, input: Input): Set<string> {
    const spec: ActionSpec = ACTIONS[action];
    // `cluster` goes with `environment` in every action; whether the environment takes it is for the configuration to say.
    const acceptsService = spec.required.includes("database");
    const accepted = new Set<string>([
        "action",
        "cluster",
        ...(acceptsService ? ["service"] : []),
        ...spec.required,
        ...spec.optional,
    ]);
    const extra = Object.keys(input).filter((name) => present(input[name]) && !accepted.has(name));
    if (extra.length > 0) throw new InputError(`mongo ${action} does not use ${extra.join(", ")}. ${usage(action)}`);
    if (present(input.database) && present(input.service)) {
        throw new InputError("mongo: give database or service, not both; service is resolved to a database");
    }
    const missing = spec.required.filter(
        (name) => !(name === "database" && present(input.service)) && !present(input[name]),
    );
    if (missing.length > 0) throw new InputError(`mongo ${action} needs ${missing.join(", ")}. ${usage(action)}`);
    if (JSON.stringify(input).length > MAX_REQUEST_CHARACTERS)
        throw new InputError("the request is longer than 256 KiB; shorten the filter, the documents or the pipeline");
    return accepted;
}

/** Each value has its type: text, an object, or a list of objects; names are plain names. */
function checkTypes(action: ActionName, input: Input): void {
    for (const name of TEXT_PARAMS) {
        if (present(input[name]) && typeof input[name] !== "string")
            throw new InputError(`mongo ${action}: ${name} must be text (got ${shown(input[name], 30)})`);
    }
    for (const name of OBJECT_PARAMS) {
        if (present(input[name]) && !isObject(input[name]))
            throw new InputError(`mongo ${action}: ${name} must be an object (got ${shown(input[name], 30)})`);
    }
    for (const name of LIST_PARAMS) {
        const value = input[name];
        if (present(value) && (!Array.isArray(value) || value.length === 0 || !value.every(isObject))) {
            throw new InputError(`mongo ${action}: ${name} must be a list of objects`);
        }
    }
    if (present(input.database) && !DATABASE_NAME.test(input.database as string))
        throw new InputError("database must be a plain database name (letters, digits, _ and -)");
    if (present(input.collection) && !COLLECTION_NAME.test(input.collection as string))
        throw new InputError("collection must be a plain collection name (letters, digits, _ . and -)");
}

/** A whole number from 1 to `max`, when it is given. */
function checkWhole(action: ActionName, name: "limit" | "maxTimeMS", value: unknown, max: number): void {
    if (!present(value)) return;
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > max) {
        throw new InputError(`mongo ${action}: ${name} must be a whole number from 1 to ${max}`);
    }
}

/** The numbers and the words that take one of a few values. */
function checkRanges(action: ActionName, input: Input): void {
    checkWhole(action, "limit", input.limit, MAX_LIMIT);
    checkWhole(action, "maxTimeMS", input.maxTimeMS, MAX_MAX_TIME_MS);
    if (present(input.which) && input.which !== "one" && input.which !== "many")
        throw new InputError('which must be "one" or "many"');
    if (present(input.verbosity) && input.verbosity !== "queryPlanner" && input.verbosity !== "executionStats") {
        throw new InputError('verbosity must be "queryPlanner" or "executionStats"');
    }
}

/** What only some actions say about their parameters together. */
function checkActionRules(action: ActionName, input: Input): void {
    if (action === "distinct" && !/^[^$.\s][^\s]{0,255}$/.test(String(input.field)))
        throw new InputError('distinct needs a field such as "status"');
    if (action === "update" && present(input.update) === present(input.pipeline)) {
        throw new InputError(
            `mongo update needs update (operators such as {"$set": {...}}) or pipeline (stages), and not both. ${usage("update")}`,
        );
    }
    if (action === "explain" && present(input.pipeline) && (present(input.projection) || present(input.sort))) {
        throw new InputError(
            "mongo explain: give filter, projection, sort and limit for a find, or a pipeline, not both",
        );
    }
}

/**
 * Checks the shape of a call and returns it typed. Every problem is an InputError, a `TypeError` that says what to change, with
 * the usage line when the shape is wrong, so the model can correct the call at once.
 */
export function parseCall(input: Input): Call {
    const action = input.action;
    if (!isAction(action)) throw new InputError(unknownAction(action, ACTION_NAMES));
    const accepted = checkAccepted(action, input);
    checkTypes(action, input);
    checkRanges(action, input);
    checkActionRules(action, input);
    const maxTimeMS = input.maxTimeMS;
    const call: Record<string, unknown> = { action, maxTimeMS: present(maxTimeMS) ? maxTimeMS : DEFAULT_MAX_TIME_MS };
    for (const name of accepted)
        if (name !== "action" && name !== "maxTimeMS" && present(input[name])) call[name] = input[name];
    for (const name of [...OBJECT_PARAMS, ...LIST_PARAMS]) checkExtended(call[name]);
    return call as unknown as Call;
}

/** The names `scanJavaScript` refuses: they run code on the server. */
const JAVASCRIPT_KEYS: ReadonlySet<string> = new Set(["$where", "$function", "$accumulator", "$code", "$scope"]);

/** Refuses server-side JavaScript anywhere in a request, unless the environment allows it. */
export function scanJavaScript(value: unknown, allowed: boolean, depth = 0): void {
    if (allowed) return;
    if (depth > 64) throw new InputError("a request nests more than 64 levels deep");
    if (Array.isArray(value)) {
        for (const item of value) scanJavaScript(item, allowed, depth + 1);
    } else if (isObject(value)) {
        for (const [key, item] of Object.entries(value)) {
            if (JAVASCRIPT_KEYS.has(key)) {
                throw new InputError(
                    `${key} runs JavaScript on the server, which is not allowed here (it is never allowed in production)`,
                );
            }
            scanJavaScript(item, allowed, depth + 1);
        }
    }
}
