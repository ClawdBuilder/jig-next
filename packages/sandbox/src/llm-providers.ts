// LLM provider registry, strict request-path validation and clean dummy sandbox environments for the host auth proxy.
export type LlmProviderId = "anthropic" | "openai" | "deepseek" | "openrouter" | "opencode-go" | "gemini" | "bedrock";

export type LlmAuthMode = "x-api-key" | "bearer" | "x-goog-api-key" | "bedrock-sigv4";

export interface LlmProviderSpec {
    readonly id: LlmProviderId;
    readonly defaultOrigin: string;
    readonly auth: LlmAuthMode;
    readonly allowedPaths: readonly string[];
}

export const LLM_PROVIDER_IDS: readonly LlmProviderId[] = [
    "anthropic",
    "openai",
    "deepseek",
    "openrouter",
    "opencode-go",
    "gemini",
    "bedrock",
];

export const LLM_PROVIDERS: Readonly<Record<LlmProviderId, LlmProviderSpec>> = {
    anthropic: {
        id: "anthropic",
        defaultOrigin: "https://api.anthropic.com",
        auth: "x-api-key",
        allowedPaths: ["/v1/messages", "/v1/messages/count_tokens", "/v1/complete"],
    },
    openai: {
        id: "openai",
        defaultOrigin: "https://api.openai.com",
        auth: "bearer",
        allowedPaths: ["/v1/responses", "/v1/chat/completions", "/v1/models"],
    },
    deepseek: {
        id: "deepseek",
        defaultOrigin: "https://api.deepseek.com",
        auth: "bearer",
        allowedPaths: ["/v1/chat/completions", "/chat/completions", "/v1/models"],
    },
    openrouter: {
        id: "openrouter",
        defaultOrigin: "https://openrouter.ai",
        auth: "bearer",
        allowedPaths: ["/api/v1/chat/completions", "/api/v1/messages", "/api/v1/models"],
    },
    "opencode-go": {
        id: "opencode-go",
        defaultOrigin: "https://opencode.ai",
        auth: "bearer",
        allowedPaths: [
            "/zen/go/v1/chat/completions",
            "/zen/go/v1/messages",
            "/zen/go/v1/responses",
            "/zen/go/v1/models",
            "/v1/chat/completions",
            "/v1/messages",
            "/v1/responses",
        ],
    },
    gemini: {
        id: "gemini",
        defaultOrigin: "https://generativelanguage.googleapis.com",
        auth: "x-goog-api-key",
        allowedPaths: [],
    },
    bedrock: {
        id: "bedrock",
        defaultOrigin: "https://bedrock-runtime.<region>.amazonaws.com",
        auth: "bedrock-sigv4",
        allowedPaths: [],
    },
};

const AWS_REGION = /^[a-z]{2}(?:-[a-z]+)+-\d+$/;
const GEMINI_PATH = /^\/v1beta\/models\/([^/:]+):(generateContent|streamGenerateContent|countTokens)$/;
const BEDROCK_PATH = /^\/model\/([^/]+)\/(invoke|invoke-with-response-stream|converse|converse-stream)$/;
const SAFE_MODEL_SEGMENT = /^[A-Za-z0-9._:-]+$/;

export function isLlmProviderId(value: string): value is LlmProviderId {
    return (LLM_PROVIDER_IDS as readonly string[]).includes(value);
}

export function getLlmProvider(provider: string): LlmProviderSpec {
    if (!isLlmProviderId(provider)) {
        throw new Error(`unsupported LLM provider "${provider}"; expected one of ${LLM_PROVIDER_IDS.join(", ")}`);
    }
    return LLM_PROVIDERS[provider];
}

export function isValidAwsRegion(region: string): boolean {
    return AWS_REGION.test(region);
}

/** The pinned default origin for a provider; Bedrock needs a valid AWS region. */
export function defaultLlmOrigin(provider: LlmProviderId, region?: string): string {
    if (provider !== "bedrock") return LLM_PROVIDERS[provider].defaultOrigin;
    if (region === undefined || !isValidAwsRegion(region)) {
        throw new Error("Bedrock requires a valid AWS region such as us-east-1");
    }
    return `https://bedrock-runtime.${region}.amazonaws.com`;
}

/** Validates an optional upstream URL override: HTTPS only, except opted-in loopback HTTP for tests. */
export function parseLlmUpstreamUrl(raw: string, allowInsecureLoopback: boolean): URL {
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        throw new Error("upstreamUrl is not a valid URL");
    }
    if (url.username !== "" || url.password !== "") {
        throw new Error("upstreamUrl must not contain credentials");
    }
    if (url.pathname !== "" && url.pathname !== "/") {
        throw new Error("upstreamUrl must be an origin without a path");
    }
    if (url.search !== "" || url.hash !== "") {
        throw new Error("upstreamUrl must not contain a query or fragment");
    }
    if (url.protocol === "https:") return url;
    const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost";
    if (url.protocol === "http:" && allowInsecureLoopback && loopback) return url;
    throw new Error(
        url.protocol === "http:"
            ? "upstreamUrl must use https:// unless allowInsecureLoopback is true for 127.0.0.1/localhost"
            : "upstreamUrl must use https://",
    );
}

export interface ValidatedRequestTarget {
    readonly pathname: string;
    readonly query: string;
}

/** Rejects absolute-form targets, path traversal, encoded slashes/backslashes, NUL and control characters. */
export function validateLlmRequestTarget(
    rawTarget: string,
): { ok: true; value: ValidatedRequestTarget } | { ok: false; reason: string } {
    if (rawTarget === "" || !rawTarget.startsWith("/") || rawTarget.startsWith("//")) {
        return { ok: false, reason: "request target must be an origin-form path" };
    }
    if (/[\x00-\x1f\x7f\\]/.test(rawTarget)) {
        return { ok: false, reason: "request target contains forbidden characters" };
    }
    const queryAt = rawTarget.indexOf("?");
    const pathname = queryAt < 0 ? rawTarget : rawTarget.slice(0, queryAt);
    const query = queryAt < 0 ? "" : rawTarget.slice(queryAt + 1);
    if (/(?:\.\.|%2e|%2f|%5c|%00)/i.test(pathname) || pathname.includes("//")) {
        return { ok: false, reason: "request path is not normalized" };
    }
    return { ok: true, value: { pathname, query } };
}

export interface LlmPathMatch {
    readonly pathname: string;
    readonly model?: string;
}

/** Checks a normalized pathname against the provider's allow-list and returns an extracted model id if any. */
export function matchLlmPath(
    provider: LlmProviderId,
    pathname: string,
): { ok: true; value: LlmPathMatch } | { ok: false; reason: string } {
    const spec = LLM_PROVIDERS[provider];
    if (provider === "gemini") {
        const match = GEMINI_PATH.exec(pathname);
        if (match === null) return { ok: false, reason: "path is not an allowed Gemini model route" };
        const model = match[1] ?? "";
        if (model === "" || model.length > 256 || model.includes("..") || !SAFE_MODEL_SEGMENT.test(model)) {
            return { ok: false, reason: "model id is not safe" };
        }
        return { ok: true, value: { pathname, model } };
    }
    if (provider === "bedrock") {
        const match = BEDROCK_PATH.exec(pathname);
        if (match === null) return { ok: false, reason: "path is not an allowed Bedrock model route" };
        const rawModel = match[1] ?? "";
        let model: string;
        try {
            model = decodeURIComponent(rawModel);
        } catch {
            return { ok: false, reason: "model id is not valid percent-encoding" };
        }
        if (
            model === "" ||
            model.length > 512 ||
            model.includes("/") ||
            model.includes("\\") ||
            model.includes("..") ||
            /[\x00-\x1f\x7f]/.test(model) ||
            !SAFE_MODEL_SEGMENT.test(model)
        ) {
            return { ok: false, reason: "model id is not safe" };
        }
        return { ok: true, value: { pathname, model } };
    }
    if (!spec.allowedPaths.includes(pathname)) {
        return { ok: false, reason: "path is not allowed for this provider" };
    }
    return { ok: true, value: { pathname } };
}

function escapeRegex(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Matches a model id against exact strings, `*` globs or regular expressions. */
export function llmModelAllowed(model: string, patterns?: readonly (string | RegExp)[]): boolean {
    if (patterns === undefined || patterns.length === 0) return true;
    for (const pattern of patterns) {
        if (pattern instanceof RegExp) {
            pattern.lastIndex = 0;
            if (pattern.test(model)) return true;
            continue;
        }
        if (pattern.includes("*")) {
            const regex = new RegExp(`^${pattern.split("*").map(escapeRegex).join(".*")}$`);
            if (regex.test(model)) return true;
            continue;
        }
        if (pattern === model) return true;
    }
    return false;
}

export interface LlmSandboxEnvOptions {
    readonly region?: string;
    readonly dummyAccessKeyId?: string;
    readonly dummySecretAccessKey?: string;
}

/** Environment for an agent inside the sandbox: localhost base URL(s) and per-session dummy credentials only. */
export function llmSandboxEnvFor(
    provider: LlmProviderId,
    baseUrl: string,
    dummyCredential: string,
    options: LlmSandboxEnvOptions = {},
): Record<string, string> {
    const base = baseUrl.replace(/\/+$/, "");
    switch (provider) {
        case "anthropic":
            return { ANTHROPIC_BASE_URL: base, ANTHROPIC_API_KEY: dummyCredential };
        case "openai":
            return { OPENAI_BASE_URL: `${base}/v1`, OPENAI_API_KEY: dummyCredential };
        case "deepseek":
            return {
                DEEPSEEK_BASE_URL: base,
                DEEPSEEK_API_KEY: dummyCredential,
                OPENAI_BASE_URL: `${base}/v1`,
                OPENAI_API_KEY: dummyCredential,
            };
        case "openrouter":
            return { OPENROUTER_BASE_URL: `${base}/api/v1`, OPENROUTER_API_KEY: dummyCredential };
        case "opencode-go":
            return { OPENCODE_GO_BASE_URL: base, OPENCODE_GO_API_KEY: dummyCredential };
        case "gemini":
            return { GEMINI_BASE_URL: base, GEMINI_API_KEY: dummyCredential };
        case "bedrock": {
            const region = options.region;
            if (region === undefined || !isValidAwsRegion(region)) {
                throw new Error("Bedrock sandbox env needs a valid AWS region");
            }
            const accessKeyId = options.dummyAccessKeyId ?? dummyCredential;
            const secretAccessKey = options.dummySecretAccessKey ?? dummyCredential;
            return {
                CLAUDE_CODE_USE_BEDROCK: "1",
                AWS_REGION: region,
                AWS_DEFAULT_REGION: region,
                AWS_ACCESS_KEY_ID: accessKeyId,
                AWS_SECRET_ACCESS_KEY: secretAccessKey,
                ANTHROPIC_BEDROCK_BASE_URL: base,
            };
        }
    }
}
