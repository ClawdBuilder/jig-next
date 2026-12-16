// Host-side services started for one outer sandbox session: filtered egress proxy, host LLM auth proxy, and one-shot
// MCP gateway socket. Cleaned up together on any startup failure or session exit.
import type { LoadedPolicyConfig } from "@clawdbuilder/jig-policy";
import { canonicalPath } from "./git-discovery.ts";
import { startLlmProxy } from "./llm-proxy.ts";
import type { LlmProxyOptions, RunningLlmProxy } from "./llm-proxy.ts";
import { IN_SANDBOX_MCP_SOCK, startMcpSocket } from "./mcp-socket.ts";
import type { McpSocket } from "./mcp-socket.ts";
import { startSandboxProxy } from "./proxy.ts";
import { IN_SANDBOX_HOOK_SOCK } from "./types.ts";

export interface OuterProxyLauncher {
    start(options: { allowedDomains: readonly string[]; deniedDomains: readonly string[] }): Promise<{
        socketPath?: string;
        port?: number;
        close(): Promise<void>;
    }>;
}

export interface OuterGatewayCommand {
    readonly program: string;
    readonly args?: readonly string[];
    readonly env?: NodeJS.ProcessEnv;
    readonly cwd?: string;
    readonly stderr?: "inherit" | "pipe" | "ignore";
}

export interface HostServices {
    readonly proxy?: { socketPath?: string; port?: number; close(): Promise<void> };
    readonly mcp?: McpSocket;
    readonly llm?: RunningLlmProxy;
    readonly extraSet: Record<string, string>;
}

export interface StartHostServicesInput {
    readonly sessionRoot: string;
    readonly config: LoadedPolicyConfig;
    readonly platform: NodeJS.Platform;
    readonly mode: "off" | "filtered" | "open";
    readonly env: NodeJS.ProcessEnv;
    readonly sandboxEnv?: Readonly<Record<string, string>>;
    readonly proxyLauncher?: OuterProxyLauncher;
    readonly llmProxy?: LlmProxyOptions;
    readonly llmEnv?: Readonly<Record<string, string>>;
    readonly gatewayCommand?: OuterGatewayCommand;
    readonly hookSocket?: string;
}

async function startFilteredService(
    input: StartHostServicesInput,
    extraSet: Record<string, string>,
): Promise<HostServices["proxy"]> {
    const launcher: OuterProxyLauncher = input.proxyLauncher ?? { start: (o) => startSandboxProxy(o) };
    let proxy: NonNullable<HostServices["proxy"]>;
    try {
        proxy = await launcher.start({
            allowedDomains: input.config.sandbox.network.allowedDomains,
            deniedDomains: input.config.sandbox.network.deniedDomains,
        });
    } catch (error) {
        throw new Error(
            `filtered network proxy failed to start: ${error instanceof Error ? error.message : String(error)}`,
        );
    }
    if (input.platform === "linux" && (proxy.socketPath === undefined || proxy.socketPath === "")) {
        throw new Error("filtered network proxy did not give a Unix socket path on Linux");
    }
    if (input.platform === "darwin" && (proxy.port === undefined || !Number.isInteger(proxy.port))) {
        throw new Error("filtered network proxy did not give a localhost port on macOS");
    }
    if (input.platform === "darwin" && proxy.port !== undefined) {
        const url = `http://127.0.0.1:${proxy.port}`;
        Object.assign(extraSet, {
            HTTP_PROXY: url,
            HTTPS_PROXY: url,
            http_proxy: url,
            https_proxy: url,
            NO_PROXY: "",
            no_proxy: "",
            NODE_USE_ENV_PROXY: "1",
        });
    }
    return proxy;
}

async function startLlmService(
    llmOptions: LlmProxyOptions,
    platform: NodeJS.Platform,
    extraSet: Record<string, string>,
): Promise<RunningLlmProxy> {
    let llm: RunningLlmProxy;
    try {
        llm = await startLlmProxy({
            ...llmOptions,
            platform,
            listen: llmOptions.listen ?? (platform === "linux" ? "unix" : "tcp"),
        });
    } catch (error) {
        throw new Error(`LLM auth proxy failed to start: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (platform === "linux" && (llm.socketPath === undefined || llm.socketPath === "")) {
        throw new Error("LLM auth proxy did not give a Unix socket path on Linux");
    }
    if (platform === "darwin" && (llm.port === undefined || !Number.isInteger(llm.port))) {
        throw new Error("LLM auth proxy did not give a localhost port on macOS");
    }
    Object.assign(extraSet, llm.env);
    return llm;
}

/** Starts every host-side service requested for an outer session, rolling all of them back on error. */
export async function startHostServices(input: StartHostServicesInput): Promise<HostServices> {
    const { platform, mode, env } = input;
    const extraSet: Record<string, string> = { ...(input.sandboxEnv ?? {}), JIG_OUTER_SANDBOX: "1" };
    let proxy: HostServices["proxy"];
    let mcp: McpSocket | undefined;
    let llm: RunningLlmProxy | undefined;
    try {
        if (mode === "filtered") proxy = await startFilteredService(input, extraSet);
        if (input.llmProxy !== undefined) llm = await startLlmService(input.llmProxy, platform, extraSet);
        else if (input.llmEnv !== undefined) Object.assign(extraSet, input.llmEnv);
        if (input.gatewayCommand !== undefined) {
            mcp = await startMcpSocket({
                program: input.gatewayCommand.program,
                ...(input.gatewayCommand.args === undefined ? {} : { args: input.gatewayCommand.args }),
                env: input.gatewayCommand.env ?? env,
                cwd: input.gatewayCommand.cwd ?? input.sessionRoot,
                stderr: input.gatewayCommand.stderr ?? "inherit",
            });
            void mcp.accepted.catch(() => undefined);
            if (extraSet.JIG_MCP_SOCKET === undefined) {
                extraSet.JIG_MCP_SOCKET = platform === "linux" ? IN_SANDBOX_MCP_SOCK : canonicalPath(mcp.socketPath);
            }
        }
        if (input.hookSocket !== undefined && input.hookSocket !== "" && extraSet.JIG_HOOK_SOCKET === undefined) {
            extraSet.JIG_HOOK_SOCKET = platform === "linux" ? IN_SANDBOX_HOOK_SOCK : canonicalPath(input.hookSocket);
        }
        return {
            ...(proxy === undefined ? {} : { proxy }),
            ...(mcp === undefined ? {} : { mcp }),
            ...(llm === undefined ? {} : { llm }),
            extraSet,
        };
    } catch (error) {
        if (mcp !== undefined) await mcp.close().catch(() => undefined);
        if (llm !== undefined) await llm.close().catch(() => undefined);
        if (proxy !== undefined) await proxy.close().catch(() => undefined);
        throw error;
    }
}
