// Zero-dependency AWS Signature Version 4 signer built on `node:crypto`.
import { createHash, createHmac } from "node:crypto";

export interface SigV4Credentials {
    readonly accessKeyId: string;
    readonly secretAccessKey: string;
    readonly sessionToken?: string;
}

export interface SigV4SignInput {
    readonly method: string;
    /** Request pathname (may contain percent-encoded segments such as `%3A`). */
    readonly path?: string;
    /** Alternative full URL: supplies path, query and host when not given separately. */
    readonly url?: string;
    readonly query?: URLSearchParams | string;
    readonly headers?: Readonly<Record<string, string | undefined>>;
    readonly body?: Buffer | Uint8Array | string;
    readonly region: string;
    readonly service: string;
    readonly accessKeyId?: string;
    readonly secretAccessKey?: string;
    readonly sessionToken?: string;
    readonly credentials?: SigV4Credentials;
    readonly date?: Date | string;
    readonly now?: Date | string;
    readonly host?: string;
    /** Include `x-amz-content-sha256` in the signed headers even when the caller did not pass it. */
    readonly includeContentSha256?: boolean;
}

export interface SigV4SignedHeaders {
    readonly host: string;
    readonly "x-amz-date": string;
    readonly "x-amz-content-sha256": string;
    readonly "x-amz-security-token"?: string;
    readonly authorization: string;
    readonly signedHeaders: string;
    readonly signature: string;
    readonly canonicalRequest: string;
    readonly stringToSign: string;
    readonly headers: Readonly<Record<string, string>>;
}

/** Hex SHA-256 digest of a string or buffer. */
export function sha256Hex(data: Buffer | Uint8Array | string): string {
    return createHash("sha256").update(data).digest("hex");
}

/** RFC 3986 percent-encoding, as SigV4 canonicalizes paths and query values. */
function rfc3986Encode(value: string): string {
    return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * Non-S3 SigV4 canonical URI: each segment is decoded once, then URI-encoded twice, so an already encoded model
 * version such as `v1%3A0` becomes `v1%253A0` just as AWS SDK v3 and the SigV4 specification expect.
 */
export function canonicalUriEncode(pathname: string): string {
    const path = pathname === "" ? "/" : pathname;
    return path
        .split("/")
        .map((segment) => {
            let decoded = segment;
            try {
                decoded = decodeURIComponent(segment);
            } catch {
                decoded = segment;
            }
            return rfc3986Encode(rfc3986Encode(decoded));
        })
        .join("/");
}

/** Sorted SigV4 canonical query string, ordered by encoded key then encoded value. */
export function canonicalQueryString(searchParams: URLSearchParams | string): string {
    const params =
        typeof searchParams === "string"
            ? new URLSearchParams(searchParams.startsWith("?") ? searchParams.slice(1) : searchParams)
            : searchParams;
    const pairs: Array<[string, string]> = [];
    for (const [key, value] of params) pairs.push([rfc3986Encode(key), rfc3986Encode(value)]);
    pairs.sort((left, right) => {
        if (left[0] !== right[0]) return left[0] < right[0] ? -1 : 1;
        if (left[1] !== right[1]) return left[1] < right[1] ? -1 : 1;
        return 0;
    });
    return pairs.map(([key, value]) => `${key}=${value}`).join("&");
}

function normalizeHeaderValue(value: string): string {
    return value.trim().replace(/\s+/g, " ");
}

function toDate(value: Date | string | undefined): Date {
    if (value instanceof Date) return value;
    if (typeof value === "string") {
        const parsed = new Date(value);
        if (Number.isNaN(parsed.getTime())) throw new Error("SigV4 date is invalid");
        return parsed;
    }
    return new Date();
}

function formatAmzDate(date: Date): string {
    if (Number.isNaN(date.getTime())) throw new Error("SigV4 date is invalid");
    return date.toISOString().replace(/[:-]|\.\d{3}/g, "");
}

function splitPathAndQuery(rawPath: string): { pathname: string; query: string } {
    const queryAt = rawPath.indexOf("?");
    if (queryAt < 0) return { pathname: rawPath, query: "" };
    return { pathname: rawPath.slice(0, queryAt), query: rawPath.slice(queryAt + 1) };
}

interface ResolvedTarget {
    readonly pathname: string;
    readonly query: string;
    readonly host: string;
}

function resolveTarget(input: SigV4SignInput): ResolvedTarget {
    const url = input.url === undefined ? undefined : new URL(input.url);
    const rawPath = input.path ?? url?.pathname ?? "/";
    const split = splitPathAndQuery(rawPath);
    const pathname = split.pathname === "" ? "/" : split.pathname;
    const query =
        input.query !== undefined
            ? typeof input.query === "string"
                ? input.query.startsWith("?")
                    ? input.query.slice(1)
                    : input.query
                : input.query.toString()
            : url?.search !== undefined && url.search !== ""
              ? url.search.startsWith("?")
                  ? url.search.slice(1)
                  : url.search
              : split.query;
    let host = input.host ?? url?.host;
    if (host === undefined || host === "") {
        for (const [name, value] of Object.entries(input.headers ?? {})) {
            if (value !== undefined && name.toLowerCase() === "host") {
                host = value;
                break;
            }
        }
    }
    if (host === undefined || host === "") throw new Error("SigV4 needs a host");
    return { pathname, query, host };
}

function resolveCredentials(input: SigV4SignInput): SigV4Credentials {
    const accessKeyId = input.accessKeyId ?? input.credentials?.accessKeyId;
    const secretAccessKey = input.secretAccessKey ?? input.credentials?.secretAccessKey;
    const sessionToken = input.sessionToken ?? input.credentials?.sessionToken;
    if (accessKeyId === undefined || accessKeyId === "" || secretAccessKey === undefined || secretAccessKey === "") {
        throw new Error("SigV4 needs AWS access key and secret key");
    }
    return { accessKeyId, secretAccessKey, ...(sessionToken === undefined ? {} : { sessionToken }) };
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
    return createHmac("sha256", key).update(data).digest();
}

/** Signs a request with AWS Signature Version 4. */
export function signAwsV4(input: SigV4SignInput): SigV4SignedHeaders {
    const target = resolveTarget(input);
    const credentials = resolveCredentials(input);
    const timestamp = formatAmzDate(toDate(input.date ?? input.now));
    const day = timestamp.slice(0, 8);
    const payloadHash = sha256Hex(input.body ?? "");
    const headers = new Map<string, string>();
    for (const [name, value] of Object.entries(input.headers ?? {})) {
        if (value === undefined) continue;
        const key = name.toLowerCase();
        if (key === "authorization" || key === "x-amz-date" || key === "host") continue;
        if (key === "x-amz-content-sha256") continue;
        headers.set(key, normalizeHeaderValue(value));
    }
    headers.set("host", target.host);
    headers.set("x-amz-date", timestamp);
    const wantsContentHash =
        input.includeContentSha256 === true ||
        Object.keys(input.headers ?? {}).some((name) => name.toLowerCase() === "x-amz-content-sha256");
    if (wantsContentHash) headers.set("x-amz-content-sha256", payloadHash);
    if (credentials.sessionToken !== undefined && credentials.sessionToken !== "") {
        headers.set("x-amz-security-token", normalizeHeaderValue(credentials.sessionToken));
    }

    const names = [...headers.keys()].sort();
    const signedHeaders = names.join(";");
    const canonicalHeaders = names.map((name) => `${name}:${headers.get(name)}\n`).join("");
    const canonicalRequest = [
        input.method.toUpperCase(),
        canonicalUriEncode(target.pathname),
        canonicalQueryString(target.query),
        canonicalHeaders,
        signedHeaders,
        payloadHash,
    ].join("\n");
    const scope = `${day}/${input.region}/${input.service}/aws4_request`;
    const stringToSign = ["AWS4-HMAC-SHA256", timestamp, scope, sha256Hex(canonicalRequest)].join("\n");
    const dateKey = hmacSha256(`AWS4${credentials.secretAccessKey}`, day);
    const regionKey = hmacSha256(dateKey, input.region);
    const serviceKey = hmacSha256(regionKey, input.service);
    const signingKey = hmacSha256(serviceKey, "aws4_request");
    const signature = createHmac("sha256", signingKey).update(stringToSign).digest("hex");
    const authorization =
        `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, ` +
        `SignedHeaders=${signedHeaders}, Signature=${signature}`;
    const token = headers.get("x-amz-security-token");
    const returnedHeaders: Record<string, string> = {
        ...Object.fromEntries(headers),
        authorization,
    };
    return {
        host: target.host,
        "x-amz-date": timestamp,
        "x-amz-content-sha256": payloadHash,
        ...(token === undefined ? {} : { "x-amz-security-token": token }),
        authorization,
        signedHeaders,
        signature,
        canonicalRequest,
        stringToSign,
        headers: returnedHeaders,
    };
}
