// The shapes of what reaches outside the process: sign-in, transports, tunnels, HTTP requests and the programs `exec` runs.
// These are shapes only; nothing here opens a connection.

/**
 * A credential jig-core attaches to one program call: the token the program that owns the login keeps for an account.
 * A plugin names the account, never the token.
 */
export interface ProgramCredential {
    /** The program that owns the login. Only `gh` for now. */
    program: "gh";
    /** The account name. */
    account: string;
    /** The host the token is for: `github.com`, or an enterprise host. */
    host: string;
}

/**
 * One request a sign-in service authenticates: everything a service that signs the request itself (an HMAC scheme, AWS
 * Signature Version 4) needs to sign it as it will be sent, so a POST is not signed as a GET.
 */
export interface SignInRequest {
    /** The system, as the tool calls it, such as `jira` or `logs`. */
    system: string;
    /** The full URL, with its query, as it will be called. */
    url: string;
    /** The method the request will use. */
    method: HttpMethod;
    /** The headers the request will carry: the caller's defaults, replaced by its own headers of the same name, and
     *  never the credential this service is about to give. The network adds its own (`Host`, `Content-Length`, and a
     *  `Content-Type` of `text/plain;charset=UTF-8` for a text body that has none), so a service that signs a
     *  `Content-Type` returns it among its headers. Names keep the case the caller wrote. */
    headers: Readonly<Record<string, string>>;
    /** The body as it will be sent: text or bytes, and absent when the request has none. Do not change it. */
    body?: string | Uint8Array;
}

/** Gives the headers that authenticate one request. It is asked for every request, and decides when a token has run
 *  out. A service that signs the request reads `method`, `url`, `headers` and `body` of the `SignInRequest`. */
export interface SignInService {
    headers(request: SignInRequest, signal?: AbortSignal): Promise<Readonly<Record<string, string>>>;
}

/** One HTTP request a transport carries. */
export interface TransportRequest {
    /** The system, as the tool calls it, such as `jira` or `logs`. */
    system: string;
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    /** The full URL the tool would have called itself. */
    url: string;
    headers?: Readonly<Record<string, string>>;
    body?: string;
    /** The most reply bytes the caller will read: the request's `maxBytes` (4 MiB when it gave none). jig-core cuts a
     *  longer reply to this and sets `truncated`, so a transport may stop reading instead of buffering a reply that will be
     *  thrown away. Stop one byte past it, not at it: a reply of exactly this many bytes and a longer one then look different. */
    maxBytes: number;
    /** How long the whole request may take, in milliseconds: the request's `timeoutMs` (30 s when it gave none). The
     *  `signal` fires when it runs out, so a transport that honours the signal needs nothing more; this is for one that
     *  sets a limit of its own, such as a socket's. */
    timeoutMs: number;
}

export interface TransportResponse {
    status: number;
    /** A header the reply repeated, such as `set-cookie`, may be given as a list, one entry for each time it was sent.
     *  Names may be in any case; jig-core lower-cases them. */
    headers: Readonly<Record<string, string | readonly string[]>>;
    body: string;
    /** The transport read only part of the body (a relay says so); the caller must treat it as truncated. */
    truncated?: boolean;
}

/** What a tunnel's port is: `forward` reaches one host and port, `socks` reaches any host the far side can. */
export type TunnelKind = "forward" | "socks";

/** A local port that reaches a host the machine cannot reach directly, such as a database behind a bastion. */
export interface Tunnel {
    /**
     * What the port is. `forward` (the default, for a provider that does not say): the port on 127.0.0.1 reaches the one
     * host and port that was asked for, and the tool connects to it as to that host (an SSH local forward, a cloud port
     * forward). `socks`: the port on 127.0.0.1 is a SOCKS5 proxy that reaches any host the far side can, and the tool
     * connects to its real hosts through it (a SOCKS proxy on a jump host, `ssh -D`). A tool that needs several hosts, such
     * as the members of a replica set, needs `socks`.
     */
    kind?: TunnelKind;
    /** The port on 127.0.0.1 to connect to. */
    port: number;
    close(): void | Promise<void>;
}

/** A tunnel as `tunnels.open` returns it: its kind is always set. */
export interface OpenedTunnel extends Tunnel {
    kind: TunnelKind;
}

/**
 * Opens tunnels for a company, such as an SSH forward through its jump host or a cloud port forward. `target` is where
 * the tool is going. A `forward` tunnel reaches exactly that; a `socks` tunnel reaches whatever the tool asks it for, and
 * the target only tells the provider which route to open (which jump host, which region).
 */
export interface TunnelProvider {
    open(target: { host: string; port: number }, signal?: AbortSignal): Promise<Tunnel>;
}

/** Carries requests to a company's systems itself, such as through a local sign-in proxy that holds the session, so
 *  the tool never sees a credential. */
export interface Transport {
    request(request: TransportRequest, signal?: AbortSignal): Promise<TransportResponse>;
}

/** A transport's refusal, as a structural shape. `notSent: true` means the far end was not changed by this request, so
 *  sending it again cannot repeat a change; it does not promise that nothing left the transport. */
export interface TransportRefusalInfo extends Error {
    readonly name: "TransportRefusal";
    readonly code: string;
    readonly notSent: boolean;
    readonly message: string;
    readonly requestId?: string;
}

/** The methods a request may use. A transport carries only GET, POST, PUT, PATCH and DELETE. */
export type HttpMethod = "GET" | "HEAD" | "OPTIONS" | "POST" | "PUT" | "PATCH" | "DELETE";

/** A value of a token request: plain text such as a client id, or a secret reference read just before the request. */
export type HttpValue = string | { ref: string };

/**
 * A token from a token endpoint, with no browser: the client-credentials grant (RFC 6749, section 4.4) or the
 * password grant (section 4.3). jig-core reads the secrets, asks for the token, keeps it in memory until shortly
 * before it expires, and sends it as a bearer token. The token is never written anywhere.
 */
export interface HttpOAuth {
    /** A command source reads a token the person's own tool printed; no browser and no token endpoint. */
    grant: "client_credentials" | "password" | "command";
    tokenUrl?: string;
    clientId?: HttpValue;
    /** For `grant: "command"`: the secret reference whose command prints the access token. */
    command?: HttpValue;
    /** How long a command's token is kept, in ms, when the command does not say. Default five minutes. */
    cacheMs?: number;
    /** A client with a secret signs in with HTTP Basic unless `clientAuth` is `body`. */
    clientSecret?: HttpValue;
    /** For the password grant. */
    username?: HttpValue;
    password?: HttpValue;
    scope?: string;
    /** Where the client's id and secret go: HTTP Basic (RFC 6749 asks for it first), or the form. Default `header`. */
    clientAuth?: "header" | "body";
    /** A label that keeps tokens apart, such as `api:orders/staging`. A token is reused only for the same label and
     *  the same settings. */
    cache?: string;
}

/**
 * Where the credential of a request comes from. Exactly one. A `ref` is a secret reference (`env:LOGS_TOKEN`,
 * `cmd:gh`, `pass:work/token`) that jig-core resolves just before the request, so plugin code never sees the value.
 */
export type HttpAuth =
    | { bearer: string }
    | { basic: { user: string; password: string } }
    | { header: { name: string; value: string; prefix?: string } }
    | { query: { name: string; value: string } }
    | { signIn: string }
    | { oauth: HttpOAuth };

/** One HTTP request for `http.request`. */
export interface HttpRequest {
    /** The system, as sign-in services and transports are told it, such as `jira` or `logs`. */
    system: string;
    url: string;
    method: HttpMethod;
    headers?: Readonly<Record<string, string>>;
    /** Headers the caller would send by default (an `Accept`, a `User-Agent`): a header in `headers` replaces one of the
     *  same name, and so does the credential's, whatever `onHeaderClash` says. */
    defaultHeaders?: Readonly<Record<string, string>>;
    /** Text, or bytes. A transport carries text only. */
    body?: string | Uint8Array;
    /** The credential, from a source the user configured. Not with `transport`: a transport signs in itself. */
    auth?: HttpAuth;
    /** The name of a registered transport that carries the request instead of the network. */
    transport?: string;
    /** What happens when a header in `headers` has the same name (ignoring case) as one the credential sets: the
     *  credential's `replace`s it (the default), or the request is `refuse`d with `invalid_request`, so one of the two
     *  never silently wins. */
    onHeaderClash?: "replace" | "refuse";
    /** From 1 ms to 10 minutes. Default 30 s. (A `signal` that fires with a `TimeoutError`, such as
     *  `AbortSignal.timeout`, also ends the request as a `timeout`.) It starts after the credential is in hand: a secret store may wait for
     *  you to unlock it. */
    timeoutMs?: number;
    /** The most reply bytes that are read; more is cut and `truncated` is set. From 1 byte to 64 MiB. Default 4 MiB. */
    maxBytes?: number;
    /**
     * For a reply that goes on after its last word, such as an event stream whose server keeps the connection open: stop
     * reading as soon as the reply holds this text (1 to 100 plain characters, line breaks allowed) and return what has
     * come, the text included, with `truncated` false. Not for a transport, which hands over its whole reply.
     */
    stopAt?: string;
}

export interface HttpResponse {
    status: number;
    /** Lower-case names. A redirect is never followed: its address is `headers.location`. */
    headers: Readonly<Record<string, string>>;
    /** What the reply set, as `name=value`. There is no cookie jar. */
    cookies: readonly string[];
    /** The body as text, cut at `maxBytes`. Credentials that were sent are replaced by `[redacted]`. */
    body: string;
    /** How many bytes of the reply were read. */
    bytes: number;
    /** True when the reply was longer than `maxBytes` and was cut. */
    truncated: boolean;
    /** True when the first 4 KiB of the reply hold a NUL byte, so it is probably not text. */
    binary: boolean;
}

/**
 * Why a request got no reply. `code` is one of: `invalid_request`, `auth_failed`, `no_transport`, `transport_failed`,
 * `timeout`, `aborted`, a system or TLS code such as `ECONNREFUSED` or `CERT_HAS_EXPIRED`, or `network_error` when the
 * failure had no code. The message never holds a header value, a credential or the query of the address.
 */
export interface HttpErrorInfo extends Error {
    readonly name: "HttpError";
    readonly code: string;
    /** True when the request cannot have changed anything at the far end: it was never sent, or a transport refused it
     *  and promises that nothing changed. False when it may have changed something. */
    readonly notSent: boolean;
    /** For `transport_refused`: the transport's own code. */
    readonly transportCode?: string;
    /** For `transport_refused`: the transport's request id, to match its own log line. */
    readonly requestId?: string;
}

/** What a program's output keeps when it passes `maxOutputBytes`: the start, the end, or both ends with the middle left out. */
export type OutputKeep = "head" | "tail" | "both";

export interface RunOptions {
    cwd?: string;
    /** Default 60 000. */
    timeoutMs?: number;
    /** Written to the process's standard input. */
    input?: string;
    /** Added to a minimal environment; the parent's environment is not passed whole. */
    env?: Readonly<Record<string, string>>;
    /** A credential jig-core resolves and attaches to this one call, and registers for redaction. */
    credential?: ProgramCredential;
    signal?: AbortSignal;
    /** Output beyond this is cut. Default 10 MiB. */
    maxOutputBytes?: number;
    /** What is kept when the output is cut: the start (the default), the end, or both ends. */
    keep?: OutputKeep;
}

export interface RunResult {
    code: number;
    stdout: string;
    stderr: string;
    timedOut: boolean;
}
