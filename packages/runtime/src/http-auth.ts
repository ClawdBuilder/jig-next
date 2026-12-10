// The credential of one request: where it comes from, how it goes on the request, and how it is taken out of the reply
// again. It is read just before the request and never returned to the caller.
import type {
    HttpAuth,
    HttpOAuth,
    HttpRequest,
    HttpResponse,
    SignInRequest,
    TransportRequest,
    TransportResponse,
} from "@clawdbuilder/jig-protocol";
import { HttpError, isHttpError } from "./http-error.ts";
import { REDACTED, stopped } from "./http-wire.ts";
import { createTokens } from "./oauth.ts";
import type { Tokens } from "./oauth.ts";
import { isObject } from "./text.ts";

/** What `createHttp` needs from the outside. The runtime passes its own; a test passes fakes. */
export interface HttpDeps {
    /** The network. Looked up when a request is sent. Default: the global `fetch`. */
    fetch?: typeof fetch;
    secrets: { resolve(ref: string, signal?: AbortSignal, options?: { fresh?: boolean }): Promise<string> };
    signIn: {
        headers(name: string, request: SignInRequest, signal?: AbortSignal): Promise<Readonly<Record<string, string>>>;
    };
    transports: { request(name: string, request: TransportRequest, signal?: AbortSignal): Promise<TransportResponse> };
    /** Hides a value that was made here, such as a Basic pair or an OAuth token, from every tool result. */
    redact?: (value: string) => void;
    /** The clock of the token cache, in milliseconds. Default `Date.now`. */
    now?: () => number;
}

export function invalid(message: string): HttpError {
    return new HttpError("invalid_request", message, true);
}

/** The credential of a request, ready to go: headers, query parameters, and every value to remove from the reply. */
export interface Credential {
    headers: Record<string, string>;
    query: Array<[string, string]>;
    secrets: string[];
    /** Set for an OAuth token: how to send the request again with a new one after a 401 for a cached token. */
    oauth?: { fresh: boolean; value: string; forget(value: string): void; again(): Promise<Credential> };
}

/** The credentials in a set of request headers: each value, and the token inside `Scheme token`, because a server may
 *  repeat the token without its scheme. */
export function credentialsOf(headers: Readonly<Record<string, string>>): string[] {
    return Object.entries(headers).flatMap(([name, value]) => {
        const token = /^(?:proxy-)?authorization$/i.test(name) ? /^\S+\s+(\S.*)$/.exec(value)?.[1] : undefined;
        return token === undefined ? [value] : [value, token];
    });
}

/** The shortest credential that is taken out of output. A shorter value is left alone: removing it would blank common
 *  words. Sign-in services' header values use the same floor (signin.ts). */
export const MIN_SCRUB_LENGTH = 8;

/** The forms in which a server may repeat a credential: as it is, inside JSON text, and URL-encoded. */
function formsOf(secret: string): string[] {
    return [secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret)];
}

/** The reply with every one of the secrets removed from its headers, its cookies and its body. */
export function scrubbed(response: HttpResponse, secrets: readonly string[]): HttpResponse {
    // The longest first: a value that contains a shorter one is replaced as a whole.
    const needles = [...new Set(secrets.filter((secret) => secret.length >= MIN_SCRUB_LENGTH).flatMap(formsOf))].sort(
        (a, b) => b.length - a.length,
    );
    if (needles.length === 0) return response;
    const clean = (text: string): string =>
        needles.reduce((out, needle) => (out.includes(needle) ? out.split(needle).join(REDACTED) : out), text);
    return {
        ...response,
        body: clean(response.body),
        headers: Object.fromEntries(Object.entries(response.headers).map(([name, value]) => [name, clean(value)])),
        cookies: response.cookies.map(clean),
    };
}

/** The headers a request carries before a credential is added: the caller's defaults, replaced by its own headers of the
 *  same name (ignoring case). `defaults` names the ones (in lower case) that are still a default, which a credential's
 *  header replaces without a clash. */
export function requestHeaders(request: HttpRequest): { headers: Record<string, string>; defaults: Set<string> } {
    const headers: Record<string, string> = {};
    const put = (name: string, value: string): void => {
        for (const given of Object.keys(headers)) if (given.toLowerCase() === name.toLowerCase()) delete headers[given];
        headers[name] = value;
    };
    for (const [name, value] of Object.entries(request.defaultHeaders ?? {})) put(name, value);
    const defaults = new Set(Object.keys(headers).map((name) => name.toLowerCase()));
    for (const [name, value] of Object.entries(request.headers ?? {})) {
        put(name, value);
        defaults.delete(name.toLowerCase());
    }
    return { headers, defaults };
}

/** Checks the shape of `auth` and returns its one kind. */
function authKind(auth: HttpAuth): string {
    if (!isObject(auth)) throw invalid("auth must be an object with one credential source");
    const kinds = Object.keys(auth).filter((key) => (auth as Record<string, unknown>)[key] !== undefined);
    const [kind] = kinds;
    if (
        kinds.length !== 1 ||
        kind === undefined ||
        !["bearer", "basic", "header", "query", "signIn", "oauth"].includes(kind)
    ) {
        throw invalid("auth must name exactly one of bearer, basic, header, query, signIn or oauth");
    }
    return kind;
}

export const text = (value: unknown): value is string => typeof value === "string" && value !== "";

/** Sends a token request: the exchange of `createHttp`, with no credential of its own. */
export type SendTokenRequest = (
    request: HttpRequest,
    deadline: AbortSignal,
    caller: AbortSignal | undefined,
) => Promise<HttpResponse>;

export type CredentialFor = (
    request: HttpRequest,
    auth: HttpAuth,
    caller: AbortSignal | undefined,
    clock: () => AbortSignal,
) => Promise<Credential>;

export function createCredentials(deps: HttpDeps, exchange: SendTokenRequest): CredentialFor {
    const tokens: Tokens = createTokens(deps.now ?? Date.now);
    const redact = deps.redact ?? (() => {});

    // Requests that share one signal (the several requests of one call) read a secret once: a store that is locked
    // asks the user to unlock it once, and a search of many buckets does not run the backend for every one. A failed
    // read is not kept, and a request with no signal reads every time. A sign-in service is asked for every request,
    // because it is the one that knows when a token has run out.
    const reads = new WeakMap<AbortSignal, Map<string, Promise<string>>>();

    /** Reads a secret. A failure is `auth_failed` with the backend's own words, which never repeat the reference. */
    async function secret(reference: string, caller: AbortSignal | undefined): Promise<string> {
        let kept = caller === undefined ? undefined : reads.get(caller);
        let pending = kept?.get(reference);
        if (pending === undefined) {
            pending = deps.secrets.resolve(reference, caller);
            if (caller !== undefined) {
                if (kept === undefined) {
                    kept = new Map();
                    reads.set(caller, kept);
                }
                const map = kept;
                map.set(reference, pending);
                pending.catch(() => map.delete(reference));
            }
        }
        try {
            return await pending;
        } catch (error) {
            throw credentialFailure(error, caller);
        }
    }

    function credentialFailure(error: unknown, caller: AbortSignal | undefined): HttpError {
        if (isHttpError(error)) return error;
        if (caller?.aborted === true) return stopped(caller, true, error);
        const message = error instanceof Error ? error.message : String(error);
        return new HttpError("auth_failed", message, true, error);
    }

    /** The credential for one request. A token's secrets are read only when a new token is needed. */
    async function credentialFor(
        request: HttpRequest,
        auth: HttpAuth,
        caller: AbortSignal | undefined,
        clock: () => AbortSignal,
    ): Promise<Credential> {
        const kind = authKind(auth);
        switch (kind) {
            case "bearer": {
                const reference = (auth as { bearer: string }).bearer;
                if (!text(reference)) throw invalid("auth.bearer must be a secret reference");
                const token = await secret(reference, caller);
                return { headers: { Authorization: `Bearer ${token}` }, query: [], secrets: [token] };
            }
            case "basic": {
                const { user, password: reference } =
                    (auth as { basic: { user: string; password: string } }).basic ?? {};
                if (typeof user !== "string" || !text(reference)) {
                    throw invalid("auth.basic needs a user name and a secret reference for the password");
                }
                const password = await secret(reference, caller);
                const pair = Buffer.from(`${user}:${password}`).toString("base64");
                // The pair sits inside a longer base64 string, which the redactor does not find on its own.
                redact(pair);
                return { headers: { Authorization: `Basic ${pair}` }, query: [], secrets: [password, pair] };
            }
            case "header": {
                const {
                    name,
                    value: reference,
                    prefix,
                } = (auth as { header: { name: string; value: string; prefix?: string } }).header ?? {};
                if (!text(name) || !text(reference) || (prefix !== undefined && typeof prefix !== "string")) {
                    throw invalid("auth.header needs a header name and a secret reference for the value");
                }
                const value = await secret(reference, caller);
                const sent = `${prefix ?? ""}${value}`;
                return { headers: { [name]: sent }, query: [], secrets: credentialsOf({ [name]: sent }).concat(value) };
            }
            case "query": {
                const { name, value: reference } = (auth as { query: { name: string; value: string } }).query ?? {};
                if (!text(name) || !text(reference)) {
                    throw invalid("auth.query needs a parameter name and a secret reference for the value");
                }
                const value = await secret(reference, caller);
                return { headers: {}, query: [[name, value]], secrets: [value] };
            }
            case "signIn": {
                const name = (auth as { signIn: string }).signIn;
                if (!text(name)) throw invalid("auth.signIn must name a sign-in service");
                try {
                    // Asked for every request: the service decides when its token has expired.
                    // It signs the request as it will be sent: the method, the headers (without this credential)
                    // and the body, and not only the address.
                    const headers = await deps.signIn.headers(
                        name,
                        {
                            system: request.system,
                            url: request.url,
                            method: request.method,
                            headers: requestHeaders(request).headers,
                            ...(request.body === undefined ? {} : { body: request.body }),
                        },
                        caller,
                    );
                    return { headers: { ...headers }, query: [], secrets: credentialsOf(headers) };
                } catch (error) {
                    throw credentialFailure(error, caller);
                }
            }
            case "oauth": {
                const oauth = (auth as { oauth: HttpOAuth }).oauth;
                const login = {
                    cache: oauth?.cache ?? "",
                    system: request.system,
                    // A command is the source of the token, not a value to reuse: after a 401 the one resend must run it
                    // again. Other grants' secrets stay cached for this call.
                    read: (reference: string) =>
                        oauth?.grant === "command"
                            ? deps.secrets.resolve(reference, caller, { fresh: true }).catch((error: unknown) => {
                                  throw credentialFailure(error, caller);
                              })
                            : secret(reference, caller),
                    redact,
                    send: (tokenRequest: HttpRequest, signal: AbortSignal) => exchange(tokenRequest, signal, caller),
                    clock,
                };
                const token = await tokens.get(login, oauth);
                return {
                    headers: { Authorization: `Bearer ${token.value}` },
                    query: [],
                    secrets: [token.value],
                    oauth: {
                        fresh: token.fresh,
                        value: token.value,
                        forget: (rejected) => tokens.forget(token.id, rejected),
                        again: async () => {
                            const next = await tokens.get(login, oauth);
                            return {
                                headers: { Authorization: `Bearer ${next.value}` },
                                query: [],
                                secrets: [next.value],
                            };
                        },
                    },
                };
            }
            default:
                throw invalid("auth must name exactly one of bearer, basic, header, query, signIn or oauth");
        }
    }

    return credentialFor;
}
