// The one request function. A search is one HTTP request that the backend's adapter described (see `Wire`), and it
// travels one of two ways: straight to the backend over HTTPS, or through a transport (a relay that jig.json declares,
// or one that was registered with the runtime).
// Everything above this file builds the same request and reads the same reply, so the query, bucketing and parsing code
// never knows which way it went, nor which kind of backend is at the other end.
//
// Jig sends the request (`jig.http.request`) and reads the credential for it, so no credential is ever in this
// connector's hands: this file says where the credential comes from and what to do with each way a request can fail. No
// message made here holds one: an error names what failed (a status, an error code) and never the headers or the body
// that were sent.
import type { HttpAuth, JigApi } from "@clawdbuilder/jig-protocol";
import { isHttpError } from "@clawdbuilder/jig-runtime";
import type { Wire } from "./backends/backend.ts";
import { RequestError, TransportFailure } from "./failure.ts";
import type { Auth, Backend } from "./settings.ts";

/** One request may take this long, whichever way it travels. */
export const REQUEST_TIMEOUT_MS = 30_000;
/** A reply bigger than this is refused. 200 hits of ordinary log lines are far smaller. */
export const MAX_REPLY_BYTES = 16 * 1024 * 1024;

/** What came back: the HTTP status and the body as text. */
export interface Reply {
    status: number;
    body: string;
}

/** Sends one request to the backend of the environment it was made for. */
export type Send = (request: object) => Promise<Reply>;

export interface SenderOptions {
    /** The Jig API of this call: it sends the request and attaches the credential. */
    jig: JigApi;
    /** The call's own signal: stopping the call stops the request. */
    signal?: AbortSignal | undefined;
    /** Default 30 seconds. */
    timeoutMs?: number;
}

/** What every request asks for, and says about its body when it has one. The adapter's own headers come after. */
function headersOf(wire: Wire): Record<string, string> {
    return {
        accept: "application/json",
        ...(wire.body === undefined ? {} : { "content-type": "application/json" }),
        ...wire.headers,
    };
}

/** Network errors that mean the connection broke while the backend was working, as it does under load. */
const CONNECTION_LOST = new Set(["ECONNRESET", "EPIPE", "UND_ERR_SOCKET"]);

/** Where the credential of a direct request comes from. Every value but `username` is a secret reference. */
function credential(auth: Auth): HttpAuth {
    switch (auth.kind) {
        case "basic":
            return { basic: { user: auth.username, password: auth.password } };
        case "apiKey":
            return { header: { name: "authorization", value: auth.apiKey, prefix: "ApiKey " } };
        case "bearer":
            return { bearer: auth.token };
        case "signIn":
            return { signIn: auth.service };
    }
}

/** `wire` says how a request of the environment travels (see `LogBackend.wire`); this adds the address and sign-in. */
export function sender(backend: Backend, wire: (request: object) => Wire, options: SenderOptions): Send {
    const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
    // One signal for every request of the call, so that a secret is read once for a search of many buckets.
    const call = AbortSignal.any(options.signal === undefined ? [] : [options.signal]);
    const how = backend.kind === "transport" ? { transport: backend.transport } : { auth: credential(backend.auth) };

    return async (request) => {
        const http = wire(request);
        const proxied =
            backend.consoleProxy === undefined
                ? undefined
                : {
                      method: "POST" as const,
                      path: `${backend.consoleProxy}?path=${encodeURIComponent(http.path)}&method=${http.method}`,
                      body: http.body,
                  };
        const sent = proxied ?? http;
        const headers = headersOf(http);
        if (proxied !== undefined && backend.kind === "direct") {
            headers["osd-xsrf"] = "true";
            headers["kbn-xsrf"] = "true";
        }
        try {
            const reply = await options.jig.http.request(
                {
                    system: "logs",
                    url: `${backend.url}${sent.path}`,
                    method: sent.method,
                    headers,
                    ...(sent.body === undefined ? {} : { body: sent.body }),
                    ...how,
                    timeoutMs,
                    maxBytes: MAX_REPLY_BYTES,
                },
                call,
            );
            if (reply.truncated) throw new RequestError("response_too_large");
            return { status: reply.status, body: reply.body };
        } catch (error) {
            throw describe(error);
        }
    };
}

/** Turns a failure of Jig's request into the ones the search knows how to handle. */
function describe(error: unknown): unknown {
    if (!isHttpError(error)) return error;
    // The user stopped the call: that is the answer, whatever the network reported.
    if (error.code === "aborted") return error.cause ?? error;
    if (error.code === "timeout") return new RequestError("timeout");
    if (error.code === "transport_refused") {
        if (!error.notSent) {
            // A relay's unknown is a lost read: the search halves the bucket and tries again, as a 504 did before.
            return new RequestError(
                error.transportCode === "TIMEOUT" ? "timeout" : "connection_lost",
                error.transportCode,
                error.requestId,
            );
        }
        const suffix = error.transportCode === undefined ? "" : ` (${error.transportCode})`;
        return new TransportFailure(
            `the log backend refused the read: ${error.message}${suffix}`,
            error.notSent,
            error.transportCode,
            error.requestId,
        );
    }
    if (CONNECTION_LOST.has(error.code)) return new RequestError("connection_lost");
    // Every network failure gets the same words, whichever error fetch reported: the tool says what to check and never
    // repeats an error text from below, which can name a host, an address or a certificate detail.
    if (error.code === "network_error")
        return new Error("cannot reach the backend: check backend.url, the network and the certificate");
    // A code that is a system or a certificate code means the backend could not be reached; the others (a credential
    // that could not be read, a transport that failed) carry their own words.
    if (/^[A-Z][A-Z0-9_]+$/.test(error.code)) {
        return new Error(
            `cannot reach the backend (${error.code}): check backend.url, the network and the certificate`,
        );
    }
    return new Error(error.message);
}
