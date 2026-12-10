// One connection of the `mongo` section: its address, its user and password, and the route to it. Only its shape is checked
// here; what depends on the kind of its environment (TLS in production) is checked when a call is made (`productionProblem`),
// because a section's check is not told the kinds of the environments.
import { parseSecretReference } from "@clawdbuilder/jig-runtime";
import { checkServices } from "./services.ts";
import type { Connection, HostPort, ParsedUri, Route, SshRoute } from "./settings-types.ts";
import { isObject, shown } from "./values.ts";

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
const SSH_FIELDS: ReadonlySet<string> = new Set(["host", "user", "key", "port"]);

const SECRET_REFERENCE = /^[a-z][a-z0-9+.-]*:\S+$/;
const HOST = /^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?|\[[0-9A-Fa-f:.]+\])$/;
const SSH_USER = /^[A-Za-z_][A-Za-z0-9_.-]{0,31}$/;
const TUNNEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const USER = /^[^\u{0}-\u{1f}\u{7f}]{1,128}$/u;
const AUTH_SOURCE = /^[A-Za-z0-9_.$-]{1,64}$/;
const URI_SHAPE = /^(mongodb(?:\+srv)?):\/\/(?:([^@/?#]*)@)?([^/?#]+)(?:\/([^?#]*))?(?:\?([^#]*))?$/;
/** Hosts on this machine: a connection to one never crosses a network. */
const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\]|::1)$/i;

/** Whether a user is a secret reference, such as `pass:mongo/staging-user`, as Jig's secret store reads one. */
export function isReference(user: string): boolean {
    return parseSecretReference(user) !== undefined;
}

function checkReference(value: unknown, key: string, errors: string[]): string | undefined {
    // The value is not repeated: a mistaken reference may be the secret itself.
    if (typeof value === "string" && SECRET_REFERENCE.test(value)) return value;
    errors.push(`${key}: must be a secret reference such as pass:mongo/staging, not the secret itself`);
    return undefined;
}

function parseHost(text: string): HostPort | undefined {
    const bracket = /^(\[[^\]]+\])(?::(\d+))?$/.exec(text);
    const plain = /^([^:]+)(?::(\d+))?$/.exec(text);
    const match = bracket ?? plain;
    if (match === null) return undefined;
    const host = match[1] as string;
    const port = match[2] === undefined ? 27017 : Number(match[2]);
    if (!HOST.test(host) || port < 1 || port > 65535) return undefined;
    return { host, port };
}

/** Options that carry a credential, switch off a check of the certificate, or turn TLS on or off outside the `tls` field. */
const URI_OPTION_REFUSED =
    /password|secret|token|authmechanismproperties|tlsinsecure|tlsallowinvalid|tlsdisablecertificaterevocationcheck|tlsdisableocspendpointcheck/i;
/** TLS is turned on or off by the connection's `tls` field only, so there is one switch to read. */
const URI_TLS_SWITCH = /^(?:tls|ssl)$/i;
/** Sign-in mechanisms that need a package Jig's bundled driver does not carry (Kerberos, AWS, OIDC). */
const UNBUNDLED_MECHANISMS: ReadonlySet<string> = new Set(["GSSAPI", "MONGODB-AWS", "MONGODB-OIDC"]);
/** Compressors that need a native package Jig's bundled driver does not carry. */
const UNBUNDLED_COMPRESSORS: ReadonlySet<string> = new Set(["snappy", "zstd"]);
const NOT_BUNDLED = "is not available in Jig's bundled MongoDB driver";

/** Why one option of a connection string is refused, or undefined when it is not. */
function optionProblem(option: string): string | undefined {
    const [rawName = "", rawValue = ""] = option.split("=");
    const name = decodeURIComponent(rawName);
    const value = decodeURIComponent(rawValue);
    if (URI_TLS_SWITCH.test(name)) {
        return `the option ${shown(name, 30)} is not allowed: turn TLS on or off with the tls field of the connection`;
    }
    if (URI_OPTION_REFUSED.test(name)) {
        return `the option ${shown(name, 30)} is not allowed: credentials go in password, and TLS checks stay on`;
    }
    if (/^authmechanism$/i.test(name) && UNBUNDLED_MECHANISMS.has(value.toUpperCase())) {
        return `authMechanism ${shown(value, 30)} ${NOT_BUNDLED}: use SCRAM-SHA-256, SCRAM-SHA-1 or MONGODB-X509`;
    }
    if (/^compressors$/i.test(name)) {
        const unbundled = value.split(",").find((one) => UNBUNDLED_COMPRESSORS.has(one.trim().toLowerCase()));
        if (unbundled !== undefined) return `the compressor ${shown(unbundled, 30)} ${NOT_BUNDLED}: use zlib or none`;
    }
    return undefined;
}

/** Reads a connection string. A string with a user in it, a password option or an option that weakens TLS is refused. */
function checkUri(value: unknown, at: string, errors: string[]): ParsedUri | undefined {
    const bad = (message: string): undefined => {
        errors.push(`${at}: ${message}`);
        return undefined;
    };
    if (typeof value !== "string" || value === "")
        return bad('required, such as "mongodb://db.staging.example.com:27017"');
    const match = URI_SHAPE.exec(value);
    if (match === null) return bad("must be a mongodb:// or mongodb+srv:// address");
    const [, scheme, userinfo, hostText, database = "", options = ""] = match as unknown as [
        string,
        "mongodb" | "mongodb+srv",
        string | undefined,
        string,
        string | undefined,
        string | undefined,
    ];
    // Never repeated in the message: it holds a password.
    if (userinfo !== undefined && userinfo !== "")
        return bad("must not hold a user or a password: put them in user and password (a secret reference)");
    const hosts = hostText.split(",").map(parseHost);
    if (hosts.some((host) => host === undefined)) return bad("a host or port in it is not valid");
    if (scheme === "mongodb+srv" && (hosts.length !== 1 || /:\d+$/.test(hostText)))
        return bad("mongodb+srv takes one host and no port");
    for (const option of options.split("&").filter(Boolean)) {
        let problem: string | undefined;
        try {
            problem = optionProblem(option);
        } catch {
            problem = "an option in it is not valid percent-encoding";
        }
        if (problem !== undefined) return bad(problem);
    }
    return { scheme, hosts: hosts as HostPort[], database, options, text: value };
}

function checkSsh(raw: unknown, at: string, errors: string[]): SshRoute | undefined {
    if (!isObject(raw)) {
        errors.push(
            `${at}: must be an object such as { "host": "bastion.example.com", "user": "agent", "key": "pass:ssh/bastion" }`,
        );
        return undefined;
    }
    const before = errors.length;
    for (const key of Object.keys(raw)) if (!SSH_FIELDS.has(key)) errors.push(`${at}.${key}: unknown field`);
    // A host or user that began with a dash would be read by ssh as an option.
    const host = typeof raw.host === "string" && HOST.test(raw.host) ? raw.host : undefined;
    if (host === undefined) errors.push(`${at}.host: required, a host name such as bastion.example.com`);
    const user = typeof raw.user === "string" && SSH_USER.test(raw.user) ? raw.user : undefined;
    if (user === undefined) errors.push(`${at}.user: required, a user name`);
    const key = checkReference(raw.key, `${at}.key`, errors);
    let port: number | undefined;
    if (raw.port !== undefined) {
        if (typeof raw.port === "number" && Number.isInteger(raw.port) && raw.port >= 1 && raw.port <= 65535)
            port = raw.port;
        else errors.push(`${at}.port: must be a whole number from 1 to 65535`);
    }
    if (errors.length > before || host === undefined || user === undefined || key === undefined) return undefined;
    return { kind: "ssh", host, user, key, ...(port === undefined ? {} : { port }) };
}

function checkVia(raw: unknown, uri: ParsedUri | undefined, at: string, errors: string[]): Route | undefined {
    if (raw === undefined) return { kind: "direct" };
    if (!isObject(raw)) {
        errors.push(`${at}: must be { "ssh": {...} } or { "tunnel": "<name>" }`);
        return undefined;
    }
    for (const key of Object.keys(raw))
        if (key !== "ssh" && key !== "tunnel") errors.push(`${at}.${key}: unknown field`);
    if ("ssh" in raw && "tunnel" in raw) {
        errors.push(`${at}: use ssh or tunnel, not both`);
        return undefined;
    }
    if ("tunnel" in raw) {
        if (typeof raw.tunnel === "string" && TUNNEL_NAME.test(raw.tunnel)) return { kind: "tunnel", name: raw.tunnel };
        errors.push(`${at}.tunnel: must be the name of a tunnel a company plugin provides`);
        return undefined;
    }
    if (!("ssh" in raw)) {
        errors.push(`${at}: must be { "ssh": {...} } or { "tunnel": "<name>" }`);
        return undefined;
    }
    const route = checkSsh(raw.ssh, `${at}.ssh`, errors);
    // A forward reaches one host and port. A replica set would be discovered past it, and SRV needs the DNS of the far side.
    if (uri !== undefined && (uri.scheme === "mongodb+srv" || uri.hosts.length !== 1)) {
        errors.push(
            `${at}.ssh: needs a uri with exactly one host and port (mongodb://host:27017), not a replica set list or mongodb+srv`,
        );
    }
    return route;
}

/** The database user: plain text, or a secret reference such as `pass:mongo/staging-user`, read when the connection opens. */
function checkUser(value: unknown, key: string, errors: string[]): string | undefined {
    if (typeof value === "string" && USER.test(value)) {
        // A reference is not repeated if it is wrong; the shape of a backend is all that is checked here.
        if (!isReference(value) || SECRET_REFERENCE.test(value)) return value;
    }
    errors.push(
        `${key}: required, the database user (plain text, or a secret reference such as pass:mongo/staging-user)`,
    );
    return undefined;
}

/** Reads one connection of an environment; with errors, undefined. */
export function checkConnection(
    environment: string,
    raw: unknown,
    errors: string[],
    cluster?: string,
): Connection | undefined {
    const at = `mongo.connections.${environment}${cluster === undefined ? "" : `.${cluster}`}`;
    if (!isObject(raw)) {
        errors.push(
            cluster === undefined
                ? `${at}: must be an object with uri, user and password`
                : `${at}: must be an object with uri, user and password (a connection of ${environment}), not a value`,
        );
        return undefined;
    }
    const before = errors.length;
    for (const key of Object.keys(raw)) if (!CONNECTION_FIELDS.has(key)) errors.push(`${at}.${key}: unknown field`);
    const uri = checkUri(raw.uri, `${at}.uri`, errors);
    const user = checkUser(raw.user, `${at}.user`, errors);
    const password = checkReference(raw.password, `${at}.password`, errors);
    let authSource: string | undefined;
    if (raw.authSource !== undefined) {
        if (typeof raw.authSource === "string" && AUTH_SOURCE.test(raw.authSource)) authSource = raw.authSource;
        else errors.push(`${at}.authSource: must be a database name such as admin`);
    }
    let tls: boolean | undefined;
    if (raw.tls !== undefined) {
        if (typeof raw.tls === "boolean") tls = raw.tls;
        else errors.push(`${at}.tls: must be true or false`);
    }
    let requireIndex: boolean | undefined;
    if (raw.requireIndex !== undefined) {
        if (typeof raw.requireIndex === "boolean") requireIndex = raw.requireIndex;
        else errors.push(`${at}.requireIndex: must be true or false`);
    }
    const services = checkServices(raw.services, `${at}.services`, errors);
    const via = checkVia(raw.via, uri, `${at}.via`, errors);
    if (
        errors.length > before ||
        uri === undefined ||
        user === undefined ||
        password === undefined ||
        via === undefined
    )
        return undefined;
    return {
        environment,
        ...(cluster === undefined ? {} : { cluster }),
        uri,
        user,
        password,
        via,
        ...(authSource === undefined ? {} : { authSource }),
        ...(tls === undefined ? {} : { tls }),
        ...(requireIndex === undefined ? {} : { requireIndex }),
        ...(services === undefined || services.size === 0 ? {} : { services }),
    };
}

/** Whether a connection's traffic is encrypted by the driver: `tls` on, or `mongodb+srv`, which turns it on by default. */
export function usesTls(connection: Connection): boolean {
    return connection.tls ?? connection.uri.scheme === "mongodb+srv";
}

/**
 * Why a production connection may not be used, or undefined. A production database reached straight over a network is
 * reached with TLS: a connection on this machine, or through an SSH forward or a company tunnel, is the person's route.
 */
export function productionProblem(connection: Connection, where: string): string | undefined {
    if (connection.via.kind !== "direct" || usesTls(connection)) return undefined;
    if (connection.uri.hosts.every((host) => LOOPBACK.test(host.host))) return undefined;
    return `${where} is production and its connection is not encrypted: set tls to true in its connection, or reach it through via.ssh or a tunnel`;
}
