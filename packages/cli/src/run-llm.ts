// Host LLM auth mode resolution and proxy configuration for `jig run`. Loaded lazily by `run-outer.ts` so `jig.mjs`
// startup never loads HTTP/network code.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { SANDBOX_LLM_AUTH_ORDER, stageModelLimits, stageModelProblem, ticketOf } from "@clawdbuilder/jig-policy";
import type { LoadedPolicyConfig, SandboxLlmAuthSetting } from "@clawdbuilder/jig-policy";
import type { LlmProviderId, LlmProxyOptions } from "@clawdbuilder/jig-sandbox/llm-proxy";
import { LLM_PROVIDER_IDS } from "@clawdbuilder/jig-sandbox/llm-proxy";
import type { OuterRunAgent, OuterRunRequest } from "./commands/run.ts";

const PROVIDER_ENV_KEYS: Readonly<Record<Exclude<LlmProviderId, "bedrock">, readonly string[]>> = {
    anthropic: ["ANTHROPIC_API_KEY"],
    openai: ["OPENAI_API_KEY", "CODEX_API_KEY"],
    deepseek: ["DEEPSEEK_API_KEY"],
    openrouter: ["OPENROUTER_API_KEY"],
    "opencode-go": ["OPENCODE_GO_API_KEY"],
    gemini: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
};

const rank = (mode: SandboxLlmAuthSetting): number => SANDBOX_LLM_AUTH_ORDER.indexOf(mode);

/** Strictest `sandbox.llmAuth` explicitly named by any extended (company) file, or undefined. */
function extendedLlmAuthFloor(config: LoadedPolicyConfig, personalFile: string): SandboxLlmAuthSetting | undefined {
    let strictest: SandboxLlmAuthSetting | undefined;
    for (const file of config.files) {
        if (path.resolve(file) === path.resolve(personalFile)) continue;
        try {
            const parsed = JSON.parse(readFileSync(file, "utf8")) as { sandbox?: { llmAuth?: unknown } };
            const mode = parsed?.sandbox?.llmAuth;
            if (typeof mode === "string" && (SANDBOX_LLM_AUTH_ORDER as readonly string[]).includes(mode)) {
                const typed = mode as SandboxLlmAuthSetting;
                if (strictest === undefined || rank(typed) < rank(strictest)) strictest = typed;
            }
        } catch {
            // Invalid files are already reported by config.problems.
        }
    }
    return strictest;
}

/** Resolves effective `llmAuth`, refusing any CLI flag that loosens an extended company file's floor. */
export function resolveEffectiveLlmAuth(
    config: LoadedPolicyConfig,
    personalFile: string,
    flag: SandboxLlmAuthSetting | undefined,
): SandboxLlmAuthSetting {
    if (flag === undefined) return config.sandbox.llmAuth;
    const floor = extendedLlmAuthFloor(config, personalFile);
    if (floor !== undefined && rank(flag) > rank(floor)) {
        throw new Error(
            `--llm-auth "${flag}" cannot loosen sandbox.llmAuth "${floor}" set by an extended configuration file`,
        );
    }
    return flag;
}

function firstEnv(env: NodeJS.ProcessEnv, names: readonly string[]): string | undefined {
    for (const name of names) {
        const value = env[name]?.trim();
        if (value !== undefined && value !== "") return value;
    }
    return undefined;
}

function parseProvider(raw: string): LlmProviderId {
    if (!(LLM_PROVIDER_IDS as readonly string[]).includes(raw)) {
        throw new Error(`unknown LLM provider "${raw}"; expected one of: ${LLM_PROVIDER_IDS.join(", ")}`);
    }
    return raw as LlmProviderId;
}

function baseProxyOptions(
    provider: LlmProviderId,
    request: OuterRunRequest,
    allowInsecureLoopback: boolean,
): Pick<LlmProxyOptions, "provider" | "upstreamUrl" | "allowInsecureLoopback"> {
    return {
        provider,
        ...(request.llmUpstreamFlag === undefined ? {} : { upstreamUrl: request.llmUpstreamFlag }),
        ...(allowInsecureLoopback ? { allowInsecureLoopback: true } : {}),
    };
}

function resolveApiKeyProxy(
    provider: Exclude<LlmProviderId, "bedrock">,
    env: NodeJS.ProcessEnv,
    request: OuterRunRequest,
    allowInsecureLoopback: boolean,
): LlmProxyOptions | undefined {
    const credential = firstEnv(env, PROVIDER_ENV_KEYS[provider]);
    if (credential === undefined) return undefined;
    return { ...baseProxyOptions(provider, request, allowInsecureLoopback), credential };
}

function resolveBedrockProxy(
    env: NodeJS.ProcessEnv,
    home: string,
    request: OuterRunRequest,
    allowInsecureLoopback: boolean,
): LlmProxyOptions {
    return { ...baseProxyOptions("bedrock", request, allowInsecureLoopback), env, home };
}

function resolveClaudeProxy(input: {
    env: NodeJS.ProcessEnv;
    home: string;
    profileDir?: string;
    request: OuterRunRequest;
    allowInsecureLoopback: boolean;
}): LlmProxyOptions | undefined {
    const { env, home, profileDir, request, allowInsecureLoopback } = input;
    if (request.providerFlag !== undefined) {
        const provider = parseProvider(request.providerFlag);
        if (provider === "bedrock") return resolveBedrockProxy(env, home, request, allowInsecureLoopback);
        const found = resolveApiKeyProxy(provider, env, request, allowInsecureLoopback);
        if (found === undefined) {
            throw new Error(`--provider ${provider} needs ${PROVIDER_ENV_KEYS[provider].join(" or ")} on the host`);
        }
        return found;
    }
    if (env.CLAUDE_CODE_USE_BEDROCK === "1") return resolveBedrockProxy(env, home, request, allowInsecureLoopback);
    const anthropic = resolveApiKeyProxy("anthropic", env, request, allowInsecureLoopback);
    if (anthropic !== undefined) return anthropic;
    const credFile = path.join(profileDir ?? path.join(home, ".claude"), ".credentials.json");
    if (existsSync(credFile)) {
        throw new Error(
            "Claude Code profile uses OAuth (.credentials.json) with no ANTHROPIC_API_KEY or Bedrock credentials; " +
                'under llmAuth "proxy", .credentials.json stays hidden from the sandbox. Set ANTHROPIC_API_KEY or ' +
                "CLAUDE_CODE_USE_BEDROCK=1 on the host, or explicitly opt into --llm-auth scoped-credential (warning: " +
                "Bash children share this uid and can read or copy the credential).",
        );
    }
    return undefined;
}

function resolveCodexProxy(input: {
    env: NodeJS.ProcessEnv;
    home: string;
    profileDir?: string;
    request: OuterRunRequest;
    allowInsecureLoopback: boolean;
}): LlmProxyOptions | undefined {
    const { env, home, profileDir, request, allowInsecureLoopback } = input;
    if (request.providerFlag !== undefined) {
        const provider = parseProvider(request.providerFlag);
        if (provider === "bedrock") return resolveBedrockProxy(env, home, request, allowInsecureLoopback);
        const found = resolveApiKeyProxy(provider, env, request, allowInsecureLoopback);
        if (found === undefined) {
            throw new Error(`--provider ${provider} needs ${PROVIDER_ENV_KEYS[provider].join(" or ")} on the host`);
        }
        return found;
    }
    const openai = resolveApiKeyProxy("openai", env, request, allowInsecureLoopback);
    if (openai !== undefined) return openai;
    const authFile = path.join(profileDir ?? path.join(home, ".codex"), "auth.json");
    if (existsSync(authFile)) {
        throw new Error(
            'Codex home uses OAuth (auth.json) with no OPENAI_API_KEY; under llmAuth "proxy", auth.json stays ' +
                "hidden from the sandbox. Set OPENAI_API_KEY on the host, or explicitly opt into --llm-auth " +
                "scoped-credential (warning: Bash children share this uid and can read or copy the credential).",
        );
    }
    return undefined;
}

/** Resolves host LLM proxy options for `jig run`, or undefined when no host LLM proxy is needed. */
export function resolveRunLlmProxy(input: {
    agent: OuterRunAgent;
    llmAuth: SandboxLlmAuthSetting;
    env: NodeJS.ProcessEnv;
    home: string;
    profileDir?: string;
    request: OuterRunRequest;
    allowInsecureLoopback: boolean;
}): LlmProxyOptions | undefined {
    const { agent, llmAuth, env, home, profileDir, request, allowInsecureLoopback } = input;
    if (llmAuth !== "proxy") return undefined;
    if (agent === "claude-code") {
        return resolveClaudeProxy({
            env,
            home,
            ...(profileDir === undefined ? {} : { profileDir }),
            request,
            allowInsecureLoopback,
        });
    }
    if (agent === "codex") {
        return resolveCodexProxy({
            env,
            home,
            ...(profileDir === undefined ? {} : { profileDir }),
            request,
            allowInsecureLoopback,
        });
    }
    if (request.providerFlag === undefined) return undefined;
    const provider = parseProvider(request.providerFlag);
    if (provider === "bedrock") return resolveBedrockProxy(env, home, request, allowInsecureLoopback);
    const found = resolveApiKeyProxy(provider, env, request, allowInsecureLoopback);
    if (found === undefined) {
        throw new Error(`--provider ${provider} needs ${PROVIDER_ENV_KEYS[provider].join(" or ")} on the host`);
    }
    return found;
}

/** The stage model gate for `jig run`'s host LLM proxy: asks the holds file on every request, never caching. */
export function stageModelGate(input: {
    sessionRoot: string;
    stateDir: string;
    env: NodeJS.ProcessEnv;
}): (model: string | undefined) => string | undefined {
    return (model) => {
        const ticket = ticketOf(input.env);
        const limits = stageModelLimits({
            stateDir: input.stateDir,
            root: input.sessionRoot,
            ...(ticket === undefined ? {} : { ticket }),
        });
        return stageModelProblem(limits, model);
    };
}

/** Warnings for a run with no host LLM proxy: stage model limits in force at the start cannot be enforced. */
export function stageModelWarnings(input: { sessionRoot: string; stateDir: string; env: NodeJS.ProcessEnv }): string[] {
    let limits: ReturnType<typeof stageModelLimits>;
    try {
        const ticket = ticketOf(input.env);
        limits = stageModelLimits({
            stateDir: input.stateDir,
            root: input.sessionRoot,
            ...(ticket === undefined ? {} : { ticket }),
        });
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return [
            `Jig could not check which models this stage allows: ${message}. ` +
                "Ask the person to run `workflow status` in an agent outside `jig-v2 run`, or to delete the holds file.",
        ];
    }
    const seen = new Set<string>();
    const warnings: string[] = [];
    for (const limit of limits) {
        const key = `${limit.ticket}\0${limit.stage}`;
        if (seen.has(key)) continue;
        seen.add(key);
        warnings.push(
            `stage ${limit.stage} of ${limit.ticket} names its models, but this session does not use ` +
                "Jig's model proxy, so they are not enforced",
        );
    }
    return warnings;
}
