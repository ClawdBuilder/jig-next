// What comes off the wire: the limits of a request, why one got no reply, and how a reply from the network or from a
// transport becomes the same `HttpResponse`. No credential is handled here.
import type { HttpResponse, TransportResponse } from "@clawdbuilder/jig-protocol";
import { HttpError } from "./http-error.ts";
import { isObject } from "./text.ts";

export const DEFAULT_TIMEOUT_MS = 30_000;
export const MAX_TIMEOUT_MS = 10 * 60 * 1000;
export const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;
export const MAX_MAX_BYTES = 64 * 1024 * 1024;
/** Bytes looked at for a NUL, which text never holds. */
const SNIFF_BYTES = 4096;
export const REDACTED = "[redacted]";

/** Clean a transport's words for the model: controls, bidi and zero-width are removed; a code if nothing remains. */
export function cleanRefusal(message: string, code: string): string {
    const cleaned = message
        .replace(/[\p{Cc}\p{Cf}]/gu, " ")
        .replace(/\s+/g, " ")
        .trim();
    return (cleaned === "" ? code : cleaned).slice(0, 300);
}

// ---- network failures ---------------------------------------------------------------------------------------------

/** Failures before the server has read anything: the address, the name lookup and the connection. A connection that was
 *  reset or closed is not here, because the request may have been written by then. */
const BEFORE_SENDING: ReadonlySet<string> = new Set([
    "ERR_INVALID_URL",
    "ENOTFOUND",
    "EAI_AGAIN",
    "ECONNREFUSED",
    "EHOSTUNREACH",
    "ENETUNREACH",
    "UND_ERR_CONNECT_TIMEOUT",
]);
/** The certificate is checked before any request is written, so these too mean that nothing was sent. */
const CERTIFICATE: ReadonlySet<string> = new Set([
    "DEPTH_ZERO_SELF_SIGNED_CERT",
    "SELF_SIGNED_CERT_IN_CHAIN",
    "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    "UNABLE_TO_GET_ISSUER_CERT",
    "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
    "CERT_HAS_EXPIRED",
    "CERT_NOT_YET_VALID",
    "CERT_UNTRUSTED",
    "CERT_REVOKED",
    "ERR_TLS_CERT_ALTNAME_INVALID",
]);

/** A code is shown in a message only when it looks like one. */
const CODE = /^[A-Za-z0-9_]{1,40}$/;

/** The error code of a failure, which may sit in its cause (`fetch failed` is only the outer words). */
function codeOf(error: unknown): string {
    let current: unknown = error;
    for (let depth = 0; depth < 4 && isObject(current); depth++) {
        if (typeof current.code === "string" && CODE.test(current.code)) return current.code;
        if (Array.isArray(current.errors)) {
            const inner: unknown = current.errors.find((item) => isObject(item) && typeof item.code === "string");
            if (isObject(inner) && typeof inner.code === "string" && CODE.test(inner.code)) return inner.code;
        }
        current = current.cause;
    }
    return "";
}

/** True when the caller's signal fired because time ran out (`AbortSignal.timeout`), not because the call was cancelled. */
function ranOut(caller: AbortSignal): boolean {
    return isObject(caller.reason) && caller.reason.name === "TimeoutError";
}

/** The error for a caller's signal that has fired: the time ran out, or the call was cancelled. */
export function stopped(caller: AbortSignal, notSent: boolean, error?: unknown): HttpError {
    if (ranOut(caller)) {
        return new HttpError("timeout", notSent ? "the time ran out before it was sent" : "timed out", notSent, error);
    }
    const message = notSent ? "it was cancelled before it was sent" : "cancelled";
    return new HttpError("aborted", message, notSent, caller.reason ?? error);
}

/** The error for a request that got no reply. The words come from the error code and never from Node's message, which
 *  can quote the address or a header. */
export function networkFailure(error: unknown, caller: AbortSignal | undefined, deadline: AbortSignal): HttpError {
    // The user stopped the call: that is the answer, whatever the network reported.
    if (caller?.aborted === true) return stopped(caller, false, error);
    if (deadline.aborted) return new HttpError("timeout", "timed out", false);
    // `fetch` refuses the ports that browsers block, before it connects, and says so in words and not as a code.
    if (isObject(error) && isObject(error.cause) && error.cause.message === "bad port") {
        return new HttpError("bad_port", "the port is one that fetch does not connect to", true, error);
    }
    const code = codeOf(error);
    if (BEFORE_SENDING.has(code)) return new HttpError(code, `could not connect (${code})`, true, error);
    if (CERTIFICATE.has(code)) {
        return new HttpError(
            code,
            `the TLS certificate was not accepted (${code}); certificate checks are never turned off`,
            true,
            error,
        );
    }
    if (code !== "") return new HttpError(code, `the connection failed (${code})`, false, error);
    return new HttpError("network_error", "the connection failed", false, error);
}

/** The cookies of a transport's folded `set-cookie` header: split where a new `name=` starts, not at a date's comma. */
function splitCookies(folded: string | undefined): string[] {
    if (folded === undefined || folded === "") return [];
    return folded.split(/,\s*(?=[^;,\s]+=)/).flatMap((cookie) => cookie.split(";")[0]?.trim() ?? []);
}

export async function readBody(
    response: Response,
    maxBytes: number,
    stopAt?: string,
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
    const reader = response.body?.getReader();
    if (reader === undefined) return { bytes: new Uint8Array(0), truncated: false };
    const chunks: Uint8Array[] = [];
    let size = 0;
    // The end of what was read, so that a marker split between two chunks is still found.
    let seen = "";
    for (;;) {
        const { done, value } = await reader.read();
        if (done) return { bytes: Buffer.concat(chunks), truncated: false };
        if (value.byteLength > maxBytes - size) {
            chunks.push(value.subarray(0, maxBytes - size));
            await reader.cancel().catch(() => undefined);
            return { bytes: Buffer.concat(chunks), truncated: true };
        }
        chunks.push(value);
        size += value.byteLength;
        if (stopAt !== undefined) {
            const window = seen + Buffer.from(value).toString("latin1");
            if (window.includes(stopAt)) {
                await reader.cancel().catch(() => undefined);
                return { bytes: Buffer.concat(chunks), truncated: false };
            }
            seen = window.slice(Math.max(0, window.length - (stopAt.length - 1)));
        }
    }
}

export function responseOf(
    status: number,
    headers: Record<string, string>,
    cookies: readonly string[],
    bytes: Uint8Array,
    truncated: boolean,
): HttpResponse {
    return {
        status,
        headers,
        cookies,
        body: new TextDecoder().decode(bytes),
        bytes: bytes.byteLength,
        truncated,
        binary: bytes.subarray(0, SNIFF_BYTES).includes(0),
    };
}

/** What a transport's reply becomes: its text is cut to the same limit as a reply read from the network. */
export function fromTransport(reply: TransportResponse, maxBytes: number): HttpResponse {
    const text = reply.body.length > maxBytes ? reply.body.slice(0, maxBytes) : reply.body;
    let bytes: Uint8Array = Buffer.from(text, "utf8");
    let truncated = reply.truncated === true || text !== reply.body;
    if (bytes.byteLength > maxBytes) {
        bytes = bytes.subarray(0, maxBytes);
        truncated = true;
    }
    const headers: Record<string, string> = {};
    // A header the transport gave as a list was sent several times; the reply folds it as the network path does, and a
    // `set-cookie` list is already one cookie per entry, so it is not split again.
    let listed: string[] | undefined;
    for (const [name, value] of Object.entries(reply.headers ?? {})) {
        const lower = name.toLowerCase();
        const values = typeof value === "string" ? [value] : [...value];
        if (lower === "set-cookie" && typeof value !== "string") listed = [...(listed ?? []), ...values];
        headers[lower] = [...(lower in headers ? [headers[lower]] : []), ...values].join(", ");
    }
    const cookies =
        listed === undefined
            ? splitCookies(headers["set-cookie"])
            : listed.flatMap((cookie) => cookie.split(";")[0]?.trim() ?? []);
    return responseOf(reply.status, headers, cookies, bytes, truncated);
}
