// HTTP request handling for the host LLM auth proxy: credential validation, path/model checks, body cap, header
// stripping and provider auth/SigV4 injection, and streaming response forwarding.
import { createHash, timingSafeEqual } from "node:crypto";
import http from "node:http";
import type { IncomingHttpHeaders, IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "node:http";
import https from "node:https";
import { sha256Hex, signAwsV4 } from "./sigv4.ts";
import type { AwsCredentials } from "./aws-credentials.ts";
import { llmModelAllowed, matchLlmPath, validateLlmRequestTarget } from "./llm-providers.ts";
import type { LlmAuthMode, LlmProviderId, LlmProviderSpec } from "./llm-providers.ts";

const HOP_BY_HOP = new Set([
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
]);
const STRIP_REQUEST_HEADERS = new Set([
    "authorization",
    "x-api-key",
    "x-goog-api-key",
    "x-amz-date",
    "x-amz-security-token",
    "x-amz-content-sha256",
    "host",
    "content-length",
]);

export interface ProxyRuntime {
    readonly provider: LlmProviderId;
    readonly spec: LlmProviderSpec;
    readonly apiKey?: string;
    readonly region?: string;
    readonly awsCredentials?: AwsCredentials;
    readonly upstreamUrl: URL;
    readonly allowedModels?: readonly (string | RegExp)[];
    readonly maxBodyBytes: number;
    readonly requestTimeoutMs: number;
    readonly dummyCredential: string;
    readonly dummyAccessKeyId?: string;
    readonly dummySecretAccessKey?: string;
}

class PayloadTooLargeError extends Error {}

export function sendText(res: ServerResponse, status: number, message: string): void {
    if (res.destroyed || res.headersSent) return;
    res.writeHead(status, {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
        connection: "close",
    });
    res.end(`jig-llm-proxy: ${message}\n`);
}

function headerValues(req: IncomingMessage, name: string): string[] {
    const raw = req.headers[name];
    if (raw === undefined) return [];
    return Array.isArray(raw) ? raw : [raw];
}

function bearerTokens(req: IncomingMessage): string[] {
    const tokens: string[] = [];
    for (const value of headerValues(req, "authorization")) {
        const match = /^\s*Bearer\s+(.+?)\s*$/i.exec(value);
        if (match?.[1] !== undefined && match[1] !== "") tokens.push(match[1]);
    }
    return tokens;
}

function bedrockCredentialCandidates(req: IncomingMessage): string[] {
    const out: string[] = [];
    for (const value of headerValues(req, "authorization")) {
        const trimmed = value.trim();
        if (!/^AWS4-HMAC-SHA256\b/i.test(trimmed)) continue;
        const match = /Credential=([^/,\s]+)\//.exec(trimmed);
        if (match?.[1] !== undefined && match[1] !== "") out.push(match[1]);
    }
    return out;
}

function decodeQueryComponent(value: string): string {
    try {
        return decodeURIComponent(value.replace(/\+/g, " "));
    } catch {
        return value;
    }
}

function stripGeminiKey(query: string): { values: string[]; filteredQuery: string } {
    if (query === "") return { values: [], filteredQuery: "" };
    const values: string[] = [];
    const kept: string[] = [];
    for (const segment of query.split("&")) {
        const eq = segment.indexOf("=");
        const rawKey = eq < 0 ? segment : segment.slice(0, eq);
        const rawValue = eq < 0 ? "" : segment.slice(eq + 1);
        if (decodeQueryComponent(rawKey) === "key") values.push(decodeQueryComponent(rawValue));
        else kept.push(segment);
    }
    return { values, filteredQuery: kept.join("&") };
}

function constantTimeEqual(actual: string, expected: string): boolean {
    const actualBytes = Buffer.from(actual, "utf8");
    const expectedBytes = Buffer.from(expected, "utf8");
    const actualHash = createHash("sha256").update(actualBytes).digest();
    const expectedHash = createHash("sha256").update(expectedBytes).digest();
    return timingSafeEqual(actualHash, expectedHash) && actualBytes.length === expectedBytes.length;
}

function checkGeminiAuth(
    req: IncomingMessage,
    query: string,
    expected: string,
): { ok: boolean; filteredQuery: string } {
    const headerCandidates = [...headerValues(req, "x-goog-api-key"), ...bearerTokens(req)];
    const queryKeys = stripGeminiKey(query);
    const queryMatches = queryKeys.values.map((value) => constantTimeEqual(value, expected));
    const headerMatches = headerCandidates.map((value) => constantTimeEqual(value, expected));
    if (queryMatches.some((matched) => !matched)) return { ok: false, filteredQuery: query };
    if (headerMatches.length > 0 && headerMatches.some((matched) => !matched)) {
        return { ok: false, filteredQuery: query };
    }
    const accepted = headerMatches.some(Boolean) || queryMatches.some(Boolean);
    return { ok: accepted, filteredQuery: queryKeys.filteredQuery };
}

function checkAuth(req: IncomingMessage, runtime: ProxyRuntime, query: string): { ok: boolean; filteredQuery: string } {
    const authMode: LlmAuthMode = runtime.spec.auth;
    if (runtime.provider === "gemini") return checkGeminiAuth(req, query, runtime.dummyCredential);
    let candidates: string[];
    if (authMode === "bedrock-sigv4") {
        const expected = runtime.dummyAccessKeyId ?? runtime.dummyCredential;
        candidates = [...bedrockCredentialCandidates(req), ...headerValues(req, "x-api-key")];
        return { ok: candidates.some((value) => constantTimeEqual(value, expected)), filteredQuery: query };
    }
    const expected = runtime.dummyCredential;
    if (authMode === "x-api-key") {
        candidates = [...headerValues(req, "x-api-key"), ...bearerTokens(req)];
    } else {
        candidates = [...bearerTokens(req), ...headerValues(req, "x-api-key")];
    }
    return { ok: candidates.some((value) => constantTimeEqual(value, expected)), filteredQuery: query };
}

function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const declared = req.headers["content-length"];
        if (typeof declared === "string" && /^\d+$/.test(declared.trim()) && Number(declared.trim()) > maxBytes) {
            req.resume();
            reject(new PayloadTooLargeError());
            return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        let settled = false;
        const finish = (error?: Error, body?: Buffer): void => {
            if (settled) return;
            settled = true;
            req.off("data", onData);
            req.off("end", onEnd);
            req.off("error", onError);
            req.off("aborted", onAborted);
            if (error !== undefined) reject(error);
            else resolve(body ?? Buffer.concat(chunks));
        };
        const onData = (chunk: Buffer | string): void => {
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            total += buffer.length;
            if (total > maxBytes) {
                req.pause();
                finish(new PayloadTooLargeError());
                return;
            }
            chunks.push(buffer);
        };
        const onEnd = (): void => finish();
        const onError = (error: Error): void => finish(error);
        const onAborted = (): void => finish(new Error("request aborted"));
        req.on("data", onData);
        req.on("end", onEnd);
        req.on("error", onError);
        req.on("aborted", onAborted);
    });
}

function checkAllowedModel(input: {
    runtime: ProxyRuntime;
    pathModel?: string;
    method: string;
    pathname: string;
    body: Buffer;
}): boolean {
    const { runtime, pathModel, method, pathname, body } = input;
    const patterns = runtime.allowedModels;
    if (patterns === undefined || patterns.length === 0) return true;
    if (runtime.provider === "bedrock" || runtime.provider === "gemini") {
        return pathModel !== undefined && llmModelAllowed(pathModel, patterns);
    }
    if (body.length === 0) return method === "GET" && pathname.endsWith("/models");
    let parsed: unknown;
    try {
        parsed = JSON.parse(body.toString("utf8"));
    } catch {
        return false;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return false;
    const model = (parsed as { model?: unknown }).model;
    return typeof model === "string" && llmModelAllowed(model, patterns);
}

function connectionTokens(rawHeaders: IncomingHttpHeaders): Set<string> {
    const tokens = new Set<string>();
    const raw = rawHeaders.connection;
    const values = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw];
    for (const value of values) {
        for (const token of value.split(",")) {
            const trimmed = token.trim().toLowerCase();
            if (trimmed !== "") tokens.add(trimmed);
        }
    }
    return tokens;
}

function forwardRequestHeaders(req: IncomingMessage): Record<string, string> {
    const blocked = new Set([...HOP_BY_HOP, ...STRIP_REQUEST_HEADERS, ...connectionTokens(req.headers)]);
    const headers: Record<string, string> = {};
    for (const [name, raw] of Object.entries(req.headers)) {
        const key = name.toLowerCase();
        if (blocked.has(key) || raw === undefined) continue;
        headers[key] = Array.isArray(raw) ? raw.join(", ") : String(raw);
    }
    return headers;
}

function normalizeHeaderValues(headers: Record<string, string>): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [name, value] of Object.entries(headers)) out[name] = value.trim().replace(/\s+/g, " ");
    return out;
}

function applyBedrockAuth(input: {
    runtime: ProxyRuntime;
    method: string;
    pathname: string;
    query: string;
    headers: Record<string, string>;
    body: Buffer;
}): Record<string, string> {
    const { runtime, method, pathname, query, body } = input;
    const credentials = runtime.awsCredentials as AwsCredentials;
    const normalized = normalizeHeaderValues(input.headers);
    const payloadHash = sha256Hex(body);
    const signed = signAwsV4({
        method,
        path: pathname,
        query,
        headers: { ...normalized, "x-amz-content-sha256": payloadHash },
        body,
        region: runtime.region as string,
        service: "bedrock",
        accessKeyId: credentials.accessKeyId,
        secretAccessKey: credentials.secretAccessKey,
        ...(credentials.sessionToken === undefined ? {} : { sessionToken: credentials.sessionToken }),
        host: runtime.upstreamUrl.host,
        includeContentSha256: true,
    });
    return {
        ...normalized,
        host: runtime.upstreamUrl.host,
        "x-amz-date": signed["x-amz-date"],
        "x-amz-content-sha256": signed["x-amz-content-sha256"],
        ...(signed["x-amz-security-token"] === undefined
            ? {}
            : { "x-amz-security-token": signed["x-amz-security-token"] }),
        authorization: signed.authorization,
    };
}

function buildUpstreamHeaders(input: {
    runtime: ProxyRuntime;
    req: IncomingMessage;
    pathname: string;
    query: string;
    body: Buffer;
}): Record<string, string> {
    const { runtime, req, pathname, query, body } = input;
    const base = forwardRequestHeaders(req);
    if (req.method !== "GET" || body.length > 0) base["content-length"] = String(body.length);
    if (runtime.spec.auth === "bedrock-sigv4") {
        return applyBedrockAuth({ runtime, method: req.method ?? "GET", pathname, query, headers: base, body });
    }
    const headers: Record<string, string> = { ...base, host: runtime.upstreamUrl.host };
    if (runtime.spec.auth === "x-api-key") headers["x-api-key"] = runtime.apiKey as string;
    else if (runtime.spec.auth === "bearer") headers.authorization = `Bearer ${runtime.apiKey as string}`;
    else if (runtime.spec.auth === "x-goog-api-key") headers["x-goog-api-key"] = runtime.apiKey as string;
    return headers;
}

function filterResponseHeaders(raw: IncomingHttpHeaders): OutgoingHttpHeaders {
    const blocked = new Set([...HOP_BY_HOP, ...connectionTokens(raw)]);
    const out: OutgoingHttpHeaders = {};
    for (const [name, value] of Object.entries(raw)) {
        if (value === undefined || blocked.has(name.toLowerCase())) continue;
        out[name] = value;
    }
    return out;
}

function forwardUpstream(input: {
    runtime: ProxyRuntime;
    req: IncomingMessage;
    res: ServerResponse;
    pathname: string;
    query: string;
    body: Buffer;
}): void {
    const { runtime, req, res, pathname, query, body } = input;
    const method = req.method ?? "GET";
    const headers = buildUpstreamHeaders({ runtime, req, pathname, query, body });
    const isHttps = runtime.upstreamUrl.protocol === "https:";
    const transport = isHttps ? https : http;
    const port = runtime.upstreamUrl.port === "" ? (isHttps ? 443 : 80) : Number(runtime.upstreamUrl.port);
    const forwardPath = `${pathname}${query === "" ? "" : `?${query}`}`;
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const clearTimer = (): void => {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
    };
    const upstreamReq = transport.request(
        {
            protocol: runtime.upstreamUrl.protocol,
            hostname: runtime.upstreamUrl.hostname,
            port,
            method,
            path: forwardPath,
            headers,
            ...(isHttps ? { rejectUnauthorized: true } : {}),
        },
        (upstreamRes) => {
            res.writeHead(upstreamRes.statusCode ?? 502, filterResponseHeaders(upstreamRes.headers));
            upstreamRes.pipe(res);
            upstreamRes.on("error", () => res.destroy());
            upstreamRes.on("end", clearTimer);
        },
    );
    timer = setTimeout(() => {
        timedOut = true;
        upstreamReq.destroy(new Error("upstream timeout"));
    }, runtime.requestTimeoutMs);
    timer.unref();
    upstreamReq.on("close", clearTimer);
    upstreamReq.on("error", () => {
        clearTimer();
        if (res.headersSent) res.destroy();
        else sendText(res, timedOut ? 504 : 502, timedOut ? "upstream timeout" : "upstream connection failed");
    });
    res.on("close", () => {
        clearTimer();
        if (!res.writableEnded) upstreamReq.destroy();
    });
    upstreamReq.end(body);
}

export async function handleLlmProxyRequest(
    req: IncomingMessage,
    res: ServerResponse,
    runtime: ProxyRuntime,
): Promise<void> {
    if (req.method === "CONNECT") {
        sendText(res, 403, "CONNECT is not allowed");
        return;
    }
    if (req.method !== "GET" && req.method !== "POST") {
        sendText(res, 405, "method not allowed");
        return;
    }
    const target = validateLlmRequestTarget(req.url ?? "");
    if (!target.ok) {
        sendText(res, 403, "forbidden");
        return;
    }
    const { pathname, query } = target.value;
    const auth = checkAuth(req, runtime, query);
    if (!auth.ok) {
        req.resume();
        sendText(res, 401, "unauthorized");
        return;
    }
    const pathMatch = matchLlmPath(runtime.provider, pathname);
    if (!pathMatch.ok) {
        req.resume();
        sendText(res, 403, "forbidden");
        return;
    }
    let body: Buffer;
    try {
        body = await readBody(req, runtime.maxBodyBytes);
    } catch (error) {
        req.resume();
        if (error instanceof PayloadTooLargeError) sendText(res, 413, "request body too large");
        else sendText(res, 400, "bad request");
        return;
    }
    if (
        !checkAllowedModel({
            runtime,
            ...(pathMatch.value.model === undefined ? {} : { pathModel: pathMatch.value.model }),
            method: req.method,
            pathname,
            body,
        })
    ) {
        sendText(res, 403, "forbidden");
        return;
    }
    forwardUpstream({ runtime, req, res, pathname, query: auth.filteredQuery, body });
}
