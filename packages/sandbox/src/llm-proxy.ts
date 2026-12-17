// Zero-dependency host LLM auth-injecting reverse proxy entry point. Holds real provider credentials on the host,
// validates a per-session dummy credential in constant time, enforces path/model allow-lists and body caps, strips caller
// auth and hop-by-hop headers, injects API-key/bearer auth or re-signs Bedrock SigV4, and streams responses back with
// backpressure. It never logs or persists prompts, bodies, responses or secret headers.
import { randomBytes } from "node:crypto";
import { chmodSync } from "node:fs";
import http from "node:http";
import type { Socket } from "node:net";
import path from "node:path";
import { resolveHostAwsCredentials } from "./aws-credentials.ts";
import type { AwsCredentials, HostAwsCredentialsOptions } from "./aws-credentials.ts";
import { makeSessionDir, removeSessionDir } from "./mcp-socket.ts";
import { handleLlmProxyRequest, sendText } from "./llm-proxy-http.ts";
import type { ProxyRuntime } from "./llm-proxy-http.ts";
import { defaultLlmOrigin, getLlmProvider, llmSandboxEnvFor, parseLlmUpstreamUrl } from "./llm-providers.ts";
import type { LlmProviderId } from "./llm-providers.ts";

const PLACEHOLDER_BASE_URL = "__JIG_LLM_BASE_URL__";
const DEFAULT_MAX_BODY_BYTES = 16 * 1024 * 1024;
const DEFAULT_REQUEST_TIMEOUT_MS = 300_000;
export interface LlmProxyOptions {
    readonly provider: LlmProviderId;
    /** Real API key or bearer token for API-key providers. */
    readonly credential?: string;
    /** Alias for `credential`. */
    readonly apiKey?: string;
    /** Either an API key string or explicit AWS credentials for Bedrock. */
    readonly credentials?: string | (AwsCredentials & { readonly region?: string });
    /** Explicit real AWS credentials for Bedrock; otherwise resolved on the host. */
    readonly awsCredentials?: AwsCredentials & { readonly region?: string };
    readonly env?: NodeJS.ProcessEnv;
    readonly home?: string;
    readonly profile?: string;
    readonly region?: string;
    readonly allowCredentialProcess?: boolean;
    readonly upstreamUrl?: string;
    readonly allowedModels?: readonly (string | RegExp)[];
    /** Asked on every authenticated, allowed request: a reason to refuse the model, or undefined. */
    readonly modelGate?: (model: string | undefined) => string | undefined;
    readonly maxBodyBytes?: number;
    readonly requestTimeoutMs?: number;
    readonly allowInsecureLoopback?: boolean;
    readonly listen?: "unix" | "tcp";
    readonly tempRoot?: string;
    readonly platform?: NodeJS.Platform;
}

export interface RunningLlmProxy {
    readonly provider: LlmProviderId;
    readonly socketPath?: string;
    readonly port?: number;
    readonly baseUrl?: string;
    readonly dummyCredential: string;
    readonly dummyAccessKeyId?: string;
    readonly dummySecretAccessKey?: string;
    readonly region?: string;
    readonly env: Readonly<Record<string, string>>;
    readonly envTemplate: Readonly<Record<string, string>>;
    close(): Promise<void>;
}

function resolveRuntime(options: LlmProxyOptions): ProxyRuntime {
    const spec = getLlmProvider(options.provider);
    const provider = spec.id;
    const providedAws =
        options.awsCredentials ?? (typeof options.credentials === "object" ? options.credentials : undefined);
    const apiKey =
        options.credential ??
        options.apiKey ??
        (typeof options.credentials === "string" ? options.credentials : undefined);
    let awsCredentials: AwsCredentials | undefined;
    let region = options.region;
    if (provider === "bedrock") {
        const resolveOptions: HostAwsCredentialsOptions = {
            ...(options.env === undefined ? {} : { env: options.env }),
            ...(options.home === undefined ? {} : { home: options.home }),
            ...(options.profile === undefined ? {} : { profile: options.profile }),
            ...(options.allowCredentialProcess === undefined
                ? {}
                : { allowCredentialProcess: options.allowCredentialProcess }),
        };
        const resolved = providedAws ?? resolveHostAwsCredentials(resolveOptions);
        awsCredentials = {
            accessKeyId: resolved.accessKeyId,
            secretAccessKey: resolved.secretAccessKey,
            ...(resolved.sessionToken === undefined ? {} : { sessionToken: resolved.sessionToken }),
        };
        region = region ?? resolved.region;
        if (region === undefined || !/^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(region)) {
            throw new Error("Bedrock requires a valid AWS region such as us-east-1");
        }
    } else if (apiKey === undefined || apiKey === "") {
        throw new Error(`missing credential for LLM provider "${provider}"`);
    }
    const allowInsecure = options.allowInsecureLoopback === true;
    const upstreamUrl =
        options.upstreamUrl === undefined
            ? new URL(defaultLlmOrigin(provider, region))
            : parseLlmUpstreamUrl(options.upstreamUrl, allowInsecure);
    const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
    if (!Number.isInteger(maxBodyBytes) || maxBodyBytes <= 0)
        throw new Error("maxBodyBytes must be a positive integer");
    const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    if (!Number.isInteger(requestTimeoutMs) || requestTimeoutMs <= 0) {
        throw new Error("requestTimeoutMs must be a positive integer");
    }
    const dummyCredential =
        provider === "bedrock"
            ? `AKIAJIGDUMMY${randomBytes(4).toString("hex").toUpperCase()}`
            : randomBytes(24).toString("hex");
    const dummyAccessKeyId = provider === "bedrock" ? dummyCredential : undefined;
    const dummySecretAccessKey = provider === "bedrock" ? randomBytes(24).toString("hex") : undefined;
    return {
        provider,
        spec,
        ...(apiKey === undefined ? {} : { apiKey }),
        ...(region === undefined ? {} : { region }),
        ...(awsCredentials === undefined ? {} : { awsCredentials }),
        upstreamUrl,
        ...(options.allowedModels === undefined ? {} : { allowedModels: options.allowedModels }),
        ...(options.modelGate === undefined ? {} : { modelGate: options.modelGate }),
        maxBodyBytes,
        requestTimeoutMs,
        dummyCredential,
        ...(dummyAccessKeyId === undefined ? {} : { dummyAccessKeyId }),
        ...(dummySecretAccessKey === undefined ? {} : { dummySecretAccessKey }),
    };
}

function sandboxEnvFor(runtime: ProxyRuntime, baseUrl: string): Record<string, string> {
    return llmSandboxEnvFor(runtime.provider, baseUrl, runtime.dummyCredential, {
        ...(runtime.region === undefined ? {} : { region: runtime.region }),
        ...(runtime.dummyAccessKeyId === undefined ? {} : { dummyAccessKeyId: runtime.dummyAccessKeyId }),
        ...(runtime.dummySecretAccessKey === undefined ? {} : { dummySecretAccessKey: runtime.dummySecretAccessKey }),
    });
}

function sunPathLimit(platform: NodeJS.Platform): number {
    return platform === "darwin" ? 104 : 108;
}

async function listenServer(server: http.Server, listen: { path: string } | { port: 0 }): Promise<void> {
    await new Promise<void>((resolve, reject) => {
        const onError = (error: Error): void => reject(error);
        server.once("error", onError);
        const ready = (): void => {
            server.off("error", onError);
            resolve();
        };
        if ("path" in listen) server.listen(listen.path, ready);
        else server.listen(0, "127.0.0.1", ready);
    });
}

/** Starts the host LLM auth proxy on a private Unix socket (Linux) or 127.0.0.1:0 (macOS). */
export async function startLlmProxy(options: LlmProxyOptions): Promise<RunningLlmProxy> {
    const runtime = resolveRuntime(options);
    const platform = options.platform ?? process.platform;
    const listenMode = options.listen ?? (platform === "linux" ? "unix" : "tcp");
    const sockets = new Set<Socket>();
    const server = http.createServer((req, res) => {
        void handleLlmProxyRequest(req, res, runtime).catch(() => {
            if (res.headersSent) res.destroy();
            else sendText(res, 502, "proxy error");
        });
    });
    server.on("connection", (socket) => {
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
    });
    server.on("connect", (_req, socket) => {
        socket.end(
            "HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\njig-llm-proxy: CONNECT is not allowed\n",
        );
    });
    server.on("upgrade", (_req, socket) => {
        socket.end(
            "HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\njig-llm-proxy: upgrade is not allowed\n",
        );
    });

    let socketDir: string | undefined;
    let socketPath: string | undefined;
    let port: number | undefined;
    if (listenMode === "unix") {
        socketDir = options.tempRoot === undefined ? makeSessionDir() : makeSessionDir(options.tempRoot);
        const candidate = path.join(socketDir, "llm.sock");
        const limit = sunPathLimit(platform);
        if (Buffer.byteLength(candidate) >= limit) {
            removeSessionDir(socketDir);
            throw new Error(
                `LLM proxy socket path is too long for sun_path (${Buffer.byteLength(candidate)} >= ${limit})`,
            );
        }
        try {
            await listenServer(server, { path: candidate });
            chmodSync(candidate, 0o600);
        } catch (error) {
            removeSessionDir(socketDir);
            throw error;
        }
        socketPath = candidate;
    } else {
        try {
            await listenServer(server, { port: 0 });
        } catch (error) {
            server.close();
            throw error;
        }
        const address = server.address();
        if (address === null || typeof address === "string") {
            server.close();
            throw new Error("LLM proxy did not get a localhost port");
        }
        port = address.port;
    }

    const envTemplate = sandboxEnvFor(runtime, PLACEHOLDER_BASE_URL);
    const baseUrl = port === undefined ? undefined : `http://127.0.0.1:${port}`;
    const env = baseUrl === undefined ? envTemplate : sandboxEnvFor(runtime, baseUrl);
    let closing: Promise<void> | undefined;
    const close = (): Promise<void> => {
        if (closing !== undefined) return closing;
        closing = (async () => {
            for (const socket of sockets) socket.destroy();
            sockets.clear();
            await new Promise<void>((resolve) => {
                if (!server.listening) {
                    resolve();
                    return;
                }
                server.close(() => resolve());
                for (const socket of sockets) socket.destroy();
            });
            if (socketDir !== undefined) removeSessionDir(socketDir);
        })();
        return closing;
    };

    return {
        provider: runtime.provider,
        ...(socketPath === undefined ? {} : { socketPath }),
        ...(port === undefined ? {} : { port }),
        ...(baseUrl === undefined ? {} : { baseUrl }),
        dummyCredential: runtime.dummyCredential,
        ...(runtime.dummyAccessKeyId === undefined ? {} : { dummyAccessKeyId: runtime.dummyAccessKeyId }),
        ...(runtime.dummySecretAccessKey === undefined ? {} : { dummySecretAccessKey: runtime.dummySecretAccessKey }),
        ...(runtime.region === undefined ? {} : { region: runtime.region }),
        env,
        envTemplate,
        close,
    };
}

export { resolveHostAwsCredentials } from "./aws-credentials.ts";
export { canonicalQueryString, canonicalUriEncode, sha256Hex, signAwsV4 } from "./sigv4.ts";
export {
    defaultLlmOrigin,
    LLM_PROVIDER_IDS,
    LLM_PROVIDERS,
    llmModelAllowed,
    llmSandboxEnvFor,
    matchLlmPath,
    parseLlmUpstreamUrl,
    validateLlmRequestTarget,
} from "./llm-providers.ts";
export type { AwsCredentials } from "./aws-credentials.ts";
export type { LlmProviderId } from "./llm-providers.ts";
