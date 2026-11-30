// One HTTP request, with the credential read for it. The runtime binds the real fetch, secrets, sign-in services and
// transports to it; a test binds fakes.
//
// What every request gets, whoever sends it:
// - The credential comes from a source the user configured (see `HttpAuth`). It is read just before the request and is
//   never returned, so connector code never holds it. Values are registered with the redactor by the secret backend and by
//   the sign-in service, and values made here (the Basic pair, an OAuth token) are registered through `redact`.
// - A redirect is never followed: it would carry the credential to an address nobody configured. A 3xx comes back as a
//   reply with its `location`.
// - The reply is read as it arrives and cut at `maxBytes`, so a huge reply is dropped before it is all in memory.
// - A failure is an `HttpError` with a `code`. Its message holds no header value, no credential and no query string.
// - Credentials that were sent are replaced by `[redacted]` in the reply, because a server may echo what it was sent.
// - A header that the credential also sets replaces the request's (or, when the request says `refuse`, is an error).
// - The deadline starts after the credential is in hand: unlocking a secret store may wait for the user.
// - A request is sent once. Nothing is retried, except one resend after a 401 for an OAuth token that came from the
//   cache: the server turned it down for an expired token before it acted, so a write is not repeated.
// The credential is in http-auth.ts; the replies and the network failures are in http-wire.ts.
import type { HttpRequest, HttpResponse, JigApi, TransportRequest } from "@clawdbuilder/jig-protocol";
import { createCredentials, invalid, requestHeaders, scrubbed, text } from "./http-auth.ts";
import type { Credential, HttpDeps } from "./http-auth.ts";
import { HttpError, isTransportRefusal } from "./http-error.ts";
import {
    cleanRefusal,
    DEFAULT_MAX_BYTES,
    DEFAULT_TIMEOUT_MS,
    fromTransport,
    MAX_MAX_BYTES,
    MAX_TIMEOUT_MS,
    networkFailure,
    readBody,
    responseOf,
    stopped,
} from "./http-wire.ts";
import { isObject, untilAborted } from "./text.ts";

/** A stop marker: plain characters and line breaks, so that it can be found in bytes read as they arrive. */
const STOP_AT = /^[\n\x20-\x7e]{1,100}$/;
const METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"]);
/** What a transport can carry: its contract has these five methods and a text body. */
const TRANSPORT_METHODS: ReadonlySet<string> = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

export function createHttp(deps: HttpDeps): JigApi["http"] {
    const send: typeof fetch = deps.fetch ?? ((input, init) => fetch(input, init));
    const credentialFor = createCredentials(deps, (request, deadline, caller) =>
        exchange(request, undefined, deadline, caller),
    );

    /** One exchange with the network or a transport, under the signal. Throws `HttpError`. */
    async function exchange(
        request: HttpRequest,
        credential: Credential | undefined,
        deadline: AbortSignal,
        caller: AbortSignal | undefined,
    ): Promise<HttpResponse> {
        const maxBytes = request.maxBytes ?? DEFAULT_MAX_BYTES;
        const signal = caller === undefined ? deadline : AbortSignal.any([caller, deadline]);
        if (signal.aborted) {
            // Nothing has gone out: say whether the call was cancelled or the time ran out first.
            if (caller?.aborted === true) throw stopped(caller, true);
            throw new HttpError("timeout", "the time ran out before it was sent", true);
        }
        // The defaults first, then the request's own, which replace a default of the same name (ignoring case).
        const { headers, defaults } = requestHeaders(request);
        if (credential !== undefined) {
            for (const [name, value] of Object.entries(credential.headers)) {
                const lower = name.toLowerCase();
                const clash = Object.keys(headers).some(
                    (given) => given.toLowerCase() === lower && !defaults.has(lower),
                );
                if (clash && request.onHeaderClash === "refuse") {
                    throw invalid(`header ${name} is set by the sign-in, so the request cannot have it too`);
                }
                // The credential's header replaces the request's, and a default's, of the same name.
                for (const given of Object.keys(headers)) if (given.toLowerCase() === lower) delete headers[given];
                headers[name] = value;
            }
        }

        if (request.transport !== undefined) return viaTransport(request, headers, signal, caller, deadline, maxBytes);

        const address = new URL(request.url);
        for (const [name, value] of credential?.query ?? []) address.searchParams.append(name, value);
        let sentHeaders: Headers;
        try {
            sentHeaders = new Headers(headers);
        } catch {
            // The message of `Headers` repeats the value, which may be a credential.
            throw invalid("a header holds a character that cannot be sent");
        }
        const init: RequestInit = {
            method: request.method,
            headers: sentHeaders,
            redirect: "manual",
            signal,
            ...(request.body === undefined ? {} : { body: request.body }),
        };
        try {
            const reply = await untilAborted(send(address.href, init), signal);
            const { bytes, truncated } = await untilAborted(readBody(reply, maxBytes, request.stopAt), signal);
            const received: Record<string, string> = {};
            reply.headers.forEach((value, name) => {
                const lower = name.toLowerCase();
                received[lower] = lower === "set-cookie" && lower in received ? `${received[lower]}, ${value}` : value;
            });
            const cookies = reply.headers.getSetCookie().flatMap((cookie) => cookie.split(";")[0]?.trim() ?? []);
            return responseOf(reply.status, received, cookies, bytes, truncated);
        } catch (error) {
            throw networkFailure(error, caller, deadline);
        }
    }

    async function viaTransport(
        request: HttpRequest,
        headers: Record<string, string>,
        signal: AbortSignal,
        caller: AbortSignal | undefined,
        deadline: AbortSignal,
        maxBytes: number,
    ): Promise<HttpResponse> {
        const name = request.transport as string;
        if (!TRANSPORT_METHODS.has(request.method)) {
            throw invalid(`a transport carries GET, POST, PUT, PATCH and DELETE, and not ${request.method}`);
        }
        if (request.body !== undefined && typeof request.body !== "string") {
            throw invalid("a transport carries a text body, and not a file or a multipart form");
        }
        const transportUrl = new URL(request.url);
        transportUrl.hash = "";
        const sent: TransportRequest = {
            system: request.system,
            method: request.method as TransportRequest["method"],
            url: transportUrl.href,
            headers,
            ...(request.body === undefined ? {} : { body: request.body }),
            maxBytes,
            timeoutMs: request.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        };
        try {
            const reply = await untilAborted(deps.transports.request(name, sent, signal), signal);
            return fromTransport(reply, maxBytes);
        } catch (error) {
            if (caller?.aborted === true) throw stopped(caller, false, error);
            if (deadline.aborted) throw new HttpError("timeout", "timed out", false);
            if (isTransportRefusal(error)) {
                throw new HttpError(
                    "transport_refused",
                    cleanRefusal(error.message, error.code),
                    error.notSent,
                    error,
                    error.code,
                    error.requestId,
                );
            }
            const message = error instanceof Error ? error.message : String(error);
            // The transports say so when none has this name; then nothing was sent.
            if (/^no transport named /.test(message)) throw new HttpError("no_transport", message, true, error);
            throw new HttpError("transport_failed", message.replace(/\s+/g, " ").slice(0, 160), false, error);
        }
    }

    return {
        async request(request, caller) {
            if (!isObject(request)) throw invalid("the request must be an object");
            if (!text(request.system)) throw invalid("the request needs a system name");
            if (typeof request.url !== "string" || !/^https?:\/\//i.test(request.url)) {
                throw invalid("the address must be an http or https address");
            }
            try {
                new URL(request.url);
            } catch {
                throw invalid("the address is not a valid web address");
            }
            if (!METHODS.has(request.method as string)) throw invalid("the method is not one that can be sent");
            if (request.auth !== undefined && request.transport !== undefined) {
                throw invalid("a transport signs in itself, so the request cannot also name a credential");
            }
            if (request.stopAt !== undefined && !(typeof request.stopAt === "string" && STOP_AT.test(request.stopAt))) {
                throw invalid("stopAt must be 1 to 100 plain characters, line breaks allowed");
            }
            if (request.transport !== undefined && !text(request.transport)) {
                throw invalid("transport must name a registered transport");
            }
            if (
                request.onHeaderClash !== undefined &&
                request.onHeaderClash !== "replace" &&
                request.onHeaderClash !== "refuse"
            ) {
                throw invalid("onHeaderClash must be replace or refuse");
            }
            for (const given of [request.headers, request.defaultHeaders]) {
                for (const [name, value] of Object.entries(given ?? {})) {
                    if (typeof value !== "string") throw invalid(`header ${name.slice(0, 40)} must be text`);
                }
            }
            const timeoutMs = Math.min(
                MAX_TIMEOUT_MS,
                Math.max(1, Math.round(request.timeoutMs ?? DEFAULT_TIMEOUT_MS)),
            );
            const maxBytes = Math.min(MAX_MAX_BYTES, Math.max(1, Math.floor(request.maxBytes ?? DEFAULT_MAX_BYTES)));
            if (Number.isNaN(timeoutMs) || Number.isNaN(maxBytes))
                throw invalid("timeoutMs and maxBytes must be numbers");
            const asked: HttpRequest = { ...request, timeoutMs, maxBytes };

            // The deadline starts at the first request that goes out, after the credential is in hand. It is a referenced
            // timer, so Node 22's test runner and short-lived programs do not end while a request is still waiting; it is
            // cleared as soon as the exchange returns.
            let clock: AbortSignal | undefined;
            let timer: ReturnType<typeof setTimeout> | undefined;
            const deadline = (): AbortSignal => {
                if (clock === undefined) {
                    const controller = new AbortController();
                    timer = setTimeout(
                        () => controller.abort(new DOMException("The operation timed out.", "TimeoutError")),
                        timeoutMs,
                    );
                    clock = controller.signal;
                }
                return clock;
            };

            try {
                let credential: Credential | undefined;
                if (request.auth !== undefined) credential = await credentialFor(asked, request.auth, caller, deadline);
                let reply = await exchange(asked, credential, deadline(), caller);
                if (credential?.oauth !== undefined && reply.status === 401 && !credential.oauth.fresh) {
                    // The server turned a cached token down before it acted, so sending again cannot repeat a write.
                    credential.oauth.forget(credential.oauth.value);
                    const again = await credential.oauth.again();
                    credential = { ...again };
                    reply = await exchange(asked, credential, deadline(), caller);
                }
                return credential === undefined ? reply : scrubbed(reply, credential.secrets);
            } finally {
                if (timer !== undefined) clearTimeout(timer);
            }
        },
    };
}
