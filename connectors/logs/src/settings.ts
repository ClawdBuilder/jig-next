// The shapes of the `logs` section of jig.json once it is checked and its defaults are filled in. Types only.

/** A value a `filter` entry may equal. */
export type FilterValue = string | number | boolean;

/** What one `filter` entry asks of its field: to equal one value, or to equal any of a list of values. */
export type FilterSetting = FilterValue | readonly FilterValue[];

/** Which kind of backend `logs.backend.url` is. A section without a type is Elasticsearch (or OpenSearch). */
export type BackendType = "elasticsearch" | "loki";

/** What every environment has, whatever the backend. */
interface Common {
    /** The field that hits show as their time. */
    timeField: string;
    /** The field that hits show as their text, and that `match` and `exclude` read. */
    messageField: string;
    /** The Jig environment this search is classified in, which decides masking and rules. */
    jigEnvironment: string;
}

/** An Elasticsearch or OpenSearch environment, with the defaults filled in. It needs no `type`: it is the default. */
export interface ElasticTarget extends Common {
    type?: "elasticsearch";
    /** An index pattern, such as `app-logs-*`. */
    index: string;
    /** Fields that must equal a value, or any of a list, for an index that holds several environments. */
    filter: Readonly<Record<string, FilterSetting>>;
    selector?: undefined;
}

/** A Loki environment: the streams its selector names, and no other. */
export interface LokiTarget extends Common {
    type: "loki";
    /** A LogQL stream selector, such as `{app="orders-api", env="staging"}`. */
    selector: string;
    /** Labels that must equal a value, or any of a list: matchers added to the selector. */
    filter: Readonly<Record<string, FilterSetting>>;
    index?: undefined;
}

/**
 * Where one environment's logs are. `type` tells the kinds apart. `index` and `selector` are each `undefined` on the
 * other kind, so either can be read on any target.
 */
export type Target = ElasticTarget | LokiTarget;

/** How a direct request signs in. Every value but `username` is a secret reference, resolved when the request is made,
 *  except `signIn`, which names a sign-in service. */
export type Auth =
    | { kind: "basic"; username: string; password: string }
    | { kind: "apiKey"; apiKey: string }
    | { kind: "bearer"; token: string }
    | { kind: "signIn"; service: string };

/** How requests reach the backend. `tenant` is Loki's, sent as the header `X-Scope-OrgID`. `consoleProxy` is the path
 *  of an OpenSearch Dashboards or Kibana console proxy that Elasticsearch requests go through. */
export type Backend =
    /** Straight to the backend over HTTPS, signed in with `auth`. */
    | { kind: "direct"; url: string; auth: Auth; tenant?: string; consoleProxy?: string }
    /** Through a transport or a relay. It signs the request in, so there is no `auth`. */
    | { kind: "transport"; url: string; transport: string; tenant?: string; consoleProxy?: string };

export interface LogsSettings {
    type: BackendType;
    backend: Backend;
    /** By the name the tool's `environment` parameter uses. */
    environments: ReadonlyMap<string, Target>;
    /** The longest window one call searches, from `maxWindow`. 7 days by default. */
    maxWindowMs: number;
    /** One request's timeout, in milliseconds, from `timeoutSeconds` (5 to 120; default 30). */
    timeoutMs: number;
}
