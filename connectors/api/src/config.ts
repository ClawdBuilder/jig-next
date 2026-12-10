// The `api` section of jig.json: where the saved requests live, which of their environments are which of Jig's, the hosts
// each environment may reach, which variables are secrets, and the few switches that go with them. Jig checks the section
// with validateApi when it loads jig.json, so the rest of the connector reads settings that are valid. Nothing here touches
// the disk: the files are read when a call needs them (see catalog.ts).
//
// Everything that widens what a request may do is here, in a file the agent cannot write, and never in a collection's own
// files, which usually sit in the repository the agent edits: the hosts a request may reach (`hosts`), the requests that
// count as reads although their method writes (`reads`), and the ports of this machine that may be called.
import { isObject, shown } from "./engine/values.ts";
import { unknownField } from "./messages.ts";
import type { Collection } from "./model.ts";
import { checkReference } from "./reference.ts";
import { SOURCES } from "./sources/index.ts";
import type { EnvironmentLister, Places, Refresher } from "./sources/source.ts";
import { isMethod } from "./engine/plan.ts";

/** A collection as configured: what to call it and how to read it. */
export interface ConfiguredCollection {
    name: string;
    /** The key of its source: `postman`, `http`, `bruno` or `openapi`. */
    kind: string;
    load(): Collection;
    /** The files and folders `load` reads. */
    watched(): readonly string[];
    /** Set when the collection is a local copy of something fetched (Postman's cloud): what the `refresh` action runs. */
    refresher?: Refresher;
    /** Set when the collection's service can list its environments by name and id (Postman's cloud). */
    environmentLister?: EnvironmentLister;
}

/** What a collection's environment name means to Jig's rules, where its requests may go, and how they get there. */
export interface EnvironmentMapping {
    /** The environment name that rules and classification know it by. A name Jig does not know counts as production. */
    environment: string;
    /** The hosts (`host` or `host:port`, as an address writes them) that the environment's requests and sign-ins may reach.
     *  None: no request runs in the environment. */
    hosts: readonly string[];
    /** A company sign-in service that signs every request in, in place of the request's own sign-in. */
    signIn?: string;
    /** A company transport that carries every request, in place of the network. */
    transport?: string;
}

/** The reference that supplies a secret variable: the same one in every environment, or one per environment. */
export interface SecretSource {
    everywhere?: string;
    /** By the collection's name for the environment. */
    byEnvironment: ReadonlyMap<string, string>;
}

export interface ApiSettings {
    /** By name. A Map, so that a name such as `constructor` is only ever a name. */
    collections: ReadonlyMap<string, ConfiguredCollection>;
    /** By the collection's name for the environment. */
    environments: ReadonlyMap<string, EnvironmentMapping>;
    /** By variable name. */
    secrets: ReadonlyMap<string, SecretSource>;
    /** Requests that read although their method does not, as `readKey` writes them: `POST orders:Reports/Search`. */
    reads: ReadonlySet<string>;
    /** Jig environment names where `call` is allowed. */
    adHoc: ReadonlySet<string>;
    timeoutSec: number;
    /** The ports of this machine that plain http may reach on 127.0.0.1 and localhost. */
    allowPlainLocal: readonly number[];
}

export const DEFAULT_TIMEOUT_SEC = 30;
export const MAX_TIMEOUT_SEC = 120;

const SECTION_FIELDS: ReadonlySet<string> = new Set([
    "collections",
    "environments",
    "secrets",
    "reads",
    "adHoc",
    "timeoutSec",
    "allowPlainLocal",
]);
const MAPPING_FIELDS: ReadonlySet<string> = new Set(["environment", "hosts", "signIn", "transport"]);

const COLLECTION_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
/** The environment names of the collections: free text, since a team names its environments as it likes. */
const ENVIRONMENT_LABEL = /^[^\u0000-\u001f\u007f]{1,60}$/;
/** The names Jig's rules know environments by. */
const ENVIRONMENT_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const VARIABLE_NAME = /^[^\s{}\u0000-\u001f\u007f]{1,100}$/;
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;
const MAX_COLLECTIONS = 50;
const MAX_LIST = 200;
const MAX_HOSTS = 20;
const MAX_LOCAL_PORTS = 5;
/** A host as an address writes it: a name or an IPv4 address, or an IPv6 one in brackets, and a port when it is not the
 *  scheme's own. */
const HOST =
    /^(?:\[[0-9a-f:.]{2,45}\]|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*)(?::\d{1,5})?$/;
/** `POST orders:Reports/Search`: a method, a collection and the request's path in it. */
const READ_ENTRY = /^([A-Z]+) ([A-Za-z0-9][A-Za-z0-9._-]{0,39}):([^\x00-\x1f\x7f]{1,200})$/;

/** Where a section is read when nobody will use what is read (`validate`): paths are checked, not followed. */
const CHECK_PLACES: Places = { home: "/" };

/** The key of a saved request in `api.reads`: its method, its collection and its path there. */
export function readKey(method: string, collection: string, path: string): string {
    return `${method} ${collection}:${path}`;
}

function checkCollection(
    name: string,
    raw: unknown,
    errors: string[],
    places: Places,
): ConfiguredCollection | undefined {
    const at = `api.collections.${name}`;
    const known = [...new Set(SOURCES.map((source) => source.kind))];
    if (!isObject(raw)) {
        errors.push(
            `${at}: must be an object with one source, such as { "postman": "<path>" } or { "http": "<folder>" }`,
        );
        return undefined;
    }
    const kinds = Object.keys(raw).filter((key) => known.includes(key));
    if (kinds.length === 0) {
        errors.push(`${at}: needs a source: one of ${known.join(", ")}`);
        for (const key of Object.keys(raw)) errors.push(unknownField(at, key, known));
        return undefined;
    }
    if (kinds.length > 1) {
        errors.push(`${at}: use exactly one source (got ${kinds.join(", ")})`);
        return undefined;
    }
    const kind = kinds[0] as string;
    const sharing = SOURCES.filter((candidate) => candidate.kind === kind);
    // The first source with the key is the default, so an entry of the wrong shape gets that source's error.
    const source = sharing.find((candidate) => candidate.handles?.(raw) === true) ?? sharing[0];
    if (source === undefined) return undefined;
    const config = source.check(raw, at, errors, places);
    if (config === undefined) return undefined;
    const refresher = source.refresher?.(config, name);
    const environmentLister = source.environmentLister?.(config, name);
    return {
        name,
        kind,
        load: () => source.load(config, name),
        watched: () => source.watched(config),
        ...(refresher === undefined ? {} : { refresher }),
        ...(environmentLister === undefined ? {} : { environmentLister }),
    };
}

function checkCollections(
    raw: unknown,
    errors: string[],
    places: Places,
): Map<string, ConfiguredCollection> | undefined {
    if (raw === undefined) {
        errors.push(
            'api.collections: required, an object that maps a name to a source, such as { "orders": { "http": "~/work/orders/http" } }',
        );
        return undefined;
    }
    if (!isObject(raw)) {
        errors.push("api.collections: must be an object that maps a name to a source");
        return undefined;
    }
    const entries = Object.entries(raw);
    if (entries.length === 0 || entries.length > MAX_COLLECTIONS) {
        errors.push(`api.collections: must name 1 to ${MAX_COLLECTIONS} collections`);
        return undefined;
    }
    const collections = new Map<string, ConfiguredCollection>();
    for (const [name, value] of entries) {
        if (!COLLECTION_NAME.test(name)) {
            errors.push(
                `api.collections: ${shown(name, 30)} is not a usable name ` +
                    "(1 to 40 letters, digits, . _ -, starting with a letter or digit)",
            );
            continue;
        }
        const collection = checkCollection(name, value, errors, places);
        if (collection !== undefined) collections.set(name, collection);
    }
    return collections;
}

function checkMapping(label: string, raw: unknown, errors: string[]): EnvironmentMapping | undefined {
    const at = `api.environments.${label}`;
    const before = errors.length;
    const bad = `${at}: must be a Jig environment name such as staging, or an object with "environment" and "hosts" (and "signIn" or "transport")`;
    if (typeof raw === "string") {
        if (ENVIRONMENT_NAME.test(raw)) return { environment: raw, hosts: [] };
        errors.push(bad);
        return undefined;
    }
    if (!isObject(raw)) {
        errors.push(bad);
        return undefined;
    }
    for (const key of Object.keys(raw))
        if (!MAPPING_FIELDS.has(key)) errors.push(unknownField(at, key, [...MAPPING_FIELDS]));
    const environment =
        typeof raw.environment === "string" && ENVIRONMENT_NAME.test(raw.environment) ? raw.environment : undefined;
    if (environment === undefined) errors.push(`${at}.environment: required, a Jig environment name such as staging`);
    const hosts = checkHosts(raw.hosts, `${at}.hosts`, errors);
    const named = (key: "signIn" | "transport", what: string): string | undefined => {
        const value = raw[key];
        if (value === undefined) return undefined;
        if (typeof value === "string" && value.trim() !== "" && value.length <= 64 && !CONTROL_CHARACTER.test(value))
            return value;
        errors.push(`${at}.${key}: must be the name of a ${what}`);
        return undefined;
    };
    const signIn = named("signIn", "sign-in service");
    const transport = named("transport", "transport");
    if (signIn !== undefined && transport !== undefined) errors.push(`${at}: use signIn or transport, not both`);
    if (errors.length > before || environment === undefined) return undefined;
    return {
        environment,
        hosts,
        ...(signIn === undefined ? {} : { signIn }),
        ...(transport === undefined ? {} : { transport }),
    };
}

/** The hosts an environment may reach, as an address writes them: lower case, and without the port of https or http. */
function checkHosts(raw: unknown, at: string, errors: string[]): string[] {
    if (raw === undefined) return [];
    const how = `${at}: must be a list of 1 to ${MAX_HOSTS} hosts, such as ["api.staging.example.com", "127.0.0.1:8080"]`;
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_HOSTS) {
        errors.push(how);
        return [];
    }
    const hosts: string[] = [];
    for (const item of raw as unknown[]) {
        const host =
            typeof item === "string"
                ? item
                      .trim()
                      .toLowerCase()
                      .replace(/:(?:443|80)$/, "")
                : undefined;
        const port = host === undefined ? undefined : /\]?:(\d+)$/.exec(host)?.[1];
        if (
            host === undefined ||
            !HOST.test(host) ||
            (port !== undefined && (Number(port) < 1 || Number(port) > 65535))
        ) {
            errors.push(
                `${at}: ${shown(item, 40)} is not a host; write it as an address does, such as api.example.com or 127.0.0.1:8080, without a scheme or a path`,
            );
            continue;
        }
        if (!hosts.includes(host)) hosts.push(host);
    }
    return hosts;
}

function checkEnvironments(raw: unknown, errors: string[]): Map<string, EnvironmentMapping> {
    const mappings = new Map<string, EnvironmentMapping>();
    if (raw === undefined) return mappings;
    if (!isObject(raw)) {
        errors.push(
            "api.environments: must be an object that maps your collections' environment names to Jig's, " +
                'such as { "Staging": { "environment": "staging", "hosts": ["api.staging.example.com"] } }',
        );
        return mappings;
    }
    if (Object.keys(raw).length > MAX_LIST) {
        errors.push(`api.environments: at most ${MAX_LIST} environments`);
        return mappings;
    }
    for (const [label, value] of Object.entries(raw)) {
        if (!ENVIRONMENT_LABEL.test(label)) {
            errors.push(
                "api.environments: an environment name is text of 1 to 60 characters with no control characters",
            );
            continue;
        }
        const mapping = checkMapping(label, value, errors);
        if (mapping !== undefined) mappings.set(label, mapping);
    }
    return mappings;
}

function checkSecrets(raw: unknown, errors: string[]): Map<string, SecretSource> {
    const secrets = new Map<string, SecretSource>();
    if (raw === undefined) return secrets;
    if (!isObject(raw)) {
        errors.push(
            'api.secrets: must be an object that maps a variable name to a secret reference, such as { "token": "pass:orders/token" }',
        );
        return secrets;
    }
    if (Object.keys(raw).length > MAX_LIST) {
        errors.push(`api.secrets: at most ${MAX_LIST} secrets`);
        return secrets;
    }
    for (const [name, value] of Object.entries(raw)) {
        if (!VARIABLE_NAME.test(name)) {
            errors.push(`api.secrets: ${shown(name, 30)} is not a usable variable name`);
            continue;
        }
        const at = `api.secrets.${name}`;
        if (typeof value === "string") {
            const reference = checkReference(value, at, errors);
            if (reference !== undefined) secrets.set(name, { everywhere: reference, byEnvironment: new Map() });
        } else if (isObject(value) && Object.keys(value).length > 0) {
            const byEnvironment = new Map<string, string>();
            for (const [label, item] of Object.entries(value)) {
                if (!ENVIRONMENT_LABEL.test(label)) {
                    errors.push(`${at}: an environment name is text of 1 to 60 characters with no control characters`);
                    continue;
                }
                const reference = checkReference(item, `${at}.${label}`, errors);
                if (reference !== undefined) byEnvironment.set(label, reference);
            }
            if (byEnvironment.size > 0) secrets.set(name, { byEnvironment });
        } else {
            errors.push(
                `${at}: must be a secret reference such as pass:work/api-token, or an object of one reference per environment`,
            );
        }
    }
    return secrets;
}

function checkNames(raw: unknown, key: string, pattern: RegExp, what: string, errors: string[]): Set<string> {
    const names = new Set<string>();
    if (raw === undefined) return names;
    if (!Array.isArray(raw) || raw.length > MAX_LIST) {
        errors.push(`${key}: must be a list of at most ${MAX_LIST} ${what}`);
        return names;
    }
    for (const item of raw as unknown[]) {
        if (typeof item === "string" && pattern.test(item)) names.add(item);
        else errors.push(`${key}: ${shown(item, 30)} is not ${what.replace(/s$/, "")}`);
    }
    return names;
}

/**
 * Checks a raw `api` section and reads it. `errors` name their key; with any error there are no settings. A misspelt field is
 * an error and not a silent default: `adhoc` would otherwise leave ad-hoc calls switched off without a word.
 */
/** `api.reads`: each entry names one saved request by its method, its collection and its path there, so that a request
 *  the agent adds with the same name elsewhere is not a read. */
function checkReads(raw: unknown, errors: string[]): Set<string> {
    const reads = new Set<string>();
    if (raw === undefined) return reads;
    if (!Array.isArray(raw) || raw.length > MAX_LIST) {
        errors.push(
            `api.reads: must be a list of at most ${MAX_LIST} requests, such as ["POST orders:Reports/Search"]`,
        );
        return reads;
    }
    for (const item of raw as unknown[]) {
        const match = typeof item === "string" ? READ_ENTRY.exec(item) : null;
        if (match === null || !isMethod(match[1])) {
            errors.push(
                `api.reads: ${shown(item, 40)} must name a request as "<METHOD> <collection>:<folder>/<name>", such as "POST orders:Reports/Search"`,
            );
            continue;
        }
        reads.add(readKey(match[1] as string, match[2] as string, (match[3] as string).replace(/^\/+|\/+$/g, "")));
    }
    return reads;
}

/** `api.allowPlainLocal`: the ports of this machine that plain http may reach. */
function checkLocalPorts(raw: unknown, errors: string[]): number[] {
    if (raw === undefined) return [];
    const ports = Array.isArray(raw) ? (raw as unknown[]) : [];
    const valid = ports.every(
        (port) => typeof port === "number" && Number.isSafeInteger(port) && port >= 1 && port <= 65535,
    );
    if (!Array.isArray(raw) || ports.length === 0 || ports.length > MAX_LOCAL_PORTS || !valid) {
        const why = raw === true ? ": true is not accepted, because it opened every port of this machine" : "";
        errors.push(`api.allowPlainLocal: must be a list of 1 to ${MAX_LOCAL_PORTS} ports, such as [8080]${why}`);
        return [];
    }
    return [...new Set(ports as number[])];
}

export function readApi(raw: unknown, places: Places = CHECK_PLACES): { settings?: ApiSettings; errors: string[] } {
    if (!isObject(raw)) return { errors: ["api: must be an object"] };
    const errors: string[] = [];
    for (const key of Object.keys(raw))
        if (!SECTION_FIELDS.has(key)) errors.push(unknownField("api", key, [...SECTION_FIELDS]));

    const collections = checkCollections(raw.collections, errors, places);
    const environments = checkEnvironments(raw.environments, errors);
    const secrets = checkSecrets(raw.secrets, errors);
    const reads = checkReads(raw.reads, errors);
    const adHoc = checkNames(raw.adHoc, "api.adHoc", ENVIRONMENT_NAME, "environment names", errors);
    const mapped = new Set([...environments.values()].map((mapping) => mapping.environment));
    for (const name of adHoc) {
        if (!mapped.has(name))
            errors.push(`api.adHoc: ${shown(name, 30)} is not an environment that api.environments maps to`);
    }

    let timeoutSec = DEFAULT_TIMEOUT_SEC;
    if (raw.timeoutSec !== undefined) {
        if (
            typeof raw.timeoutSec === "number" &&
            Number.isSafeInteger(raw.timeoutSec) &&
            raw.timeoutSec >= 1 &&
            raw.timeoutSec <= MAX_TIMEOUT_SEC
        ) {
            timeoutSec = raw.timeoutSec;
        } else {
            errors.push(`api.timeoutSec: must be a whole number from 1 to ${MAX_TIMEOUT_SEC}`);
        }
    }
    const allowPlainLocal = checkLocalPorts(raw.allowPlainLocal, errors);

    if (errors.length > 0 || collections === undefined) return { errors };
    return { errors, settings: { collections, environments, secrets, reads, adHoc, timeoutSec, allowPlainLocal } };
}

/**
 * Where an object of yours replaces a company's whole, when a company plugin gives defaults for the section: an
 * environment's entry names a sign-in service or a transport, never both, and merging two would name both; a collection's
 * entry names exactly one source, and merging a company's and a teammate's would name two and lose the whole section.
 */
export const API_REPLACE: readonly string[] = ["environments.*", "collections.*"];

/** The error messages for a raw section, for `registerSection`. An empty list means the section is valid. */
export function validateApi(raw: unknown): string[] {
    return readApi(raw).errors;
}

const parsed = new WeakMap<object, { places: Places; settings: ApiSettings | undefined }>();

/** The settings in a raw section, with `~/` in its paths read as `places.home`, or undefined when the section is absent or
 *  invalid. Read again only when the object or the places change. */
export function settingsOf(raw: unknown, places: Places): ApiSettings | undefined {
    if (!isObject(raw)) return undefined;
    const known = parsed.get(raw);
    if (known !== undefined && known.places.home === places.home && known.places.stateDir === places.stateDir)
        return known.settings;
    const settings = readApi(raw, places).settings;
    parsed.set(raw, { places: { ...places }, settings });
    return settings;
}

/** The Jig environment a collection's environment name stands for. A name nobody mapped is production, so a typo or a
 *  forgotten mapping makes the rules stricter, never looser. */
export function jigEnvironmentOf(settings: ApiSettings, label: string): string {
    return settings.environments.get(label)?.environment ?? "production";
}
