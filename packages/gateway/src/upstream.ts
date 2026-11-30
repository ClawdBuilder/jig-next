// A vendor's MCP server behind the gateway. It is started with credentials from the vault, which the agent never holds.
// Only the tools the settings name are exposed, only while they are the pinned ones, and each becomes an ordinary
// `EngineTool`: the runtime judges, asks about, masks, redacts, caps and records its calls like any other.
import { BUILT_IN_TOOLS } from "@clawdbuilder/jig-policy";
import type { ConnectorModule, EngineTool, Preview } from "@clawdbuilder/jig-protocol";
import { errorMessage, oneLine, RefusedError } from "@clawdbuilder/jig-runtime";
import type { Runtime } from "@clawdbuilder/jig-runtime";
import { Client } from "@modelcontextprotocol/client";
import type { CallToolResult, Tool } from "@modelcontextprotocol/client";
import { DEFAULT_INHERITED_ENV_VARS, StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { digestOf } from "./canonical.ts";
import { checkPin } from "./pins.ts";
import type { UpstreamToolPin } from "./pins.ts";
import { safeSearchPath } from "./safe-path.ts";
import type { UpstreamServerConfig } from "./upstream-config.ts";

/** What starting one server takes. `env` holds the resolved secrets, so it goes to the process and nowhere else. */
export interface UpstreamLaunch {
    name: string;
    command: string;
    args: string[];
    cwd: string;
    env: Record<string, string>;
}

export type UpstreamClient = Pick<Client, "listTools" | "callTool" | "close">;
export type ConnectUpstream = (launch: UpstreamLaunch) => Promise<UpstreamClient>;

export interface UpstreamOptions {
    name: string;
    config: UpstreamServerConfig;
    runtime: Runtime;
    version: string;
    /** The gateway's environment; only the usual safe variables of it reach a server. */
    env: NodeJS.ProcessEnv;
    /** The folder of `jig.json`. */
    configDir: string;
    /** The agent's working folder: no program is looked for there. */
    agentFolder: string;
    /** The tool names already in use. */
    taken: ReadonlySet<string>;
    connectClient?: ConnectUpstream | undefined;
}

/** What it takes to work out how one server is started. */
export type UpstreamStart = Pick<UpstreamOptions, "name" | "config" | "runtime" | "env" | "configDir" | "agentFolder">;

export type OpenedUpstream =
    | { ok: true; connector: ConnectorModule; notes: string[]; close(): Promise<void> }
    | { ok: false; reason: string };

const TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;

/** Starts the server over stdio. Its error output is dropped: it may print what it was given. */
export function stdioConnector(version: string): ConnectUpstream {
    return async ({ command, args, cwd, env }) => {
        const client = new Client({ name: "jig-gateway", version });
        try {
            await client.connect(new StdioClientTransport({ command, args, cwd, env, stderr: "ignore" }));
        } catch (error) {
            await client.close().catch(() => undefined);
            throw error;
        }
        return client;
    };
}

/**
 * How the server is started. Its folder is the settings folder unless one is named, never the agent's working folder: a
 * program such as `npx` looks in its folder first, and a file planted there would be run with the secrets.
 */
export async function upstreamLaunch(options: UpstreamStart): Promise<UpstreamLaunch> {
    const { name, config, runtime, env, configDir } = options;
    const inherited = DEFAULT_INHERITED_ENV_VARS.flatMap((key) => (env[key] === undefined ? [] : [[key, env[key]]]));
    // The transport adds this process's `PATH` when none is given, so a safe one is always given.
    const searchPath = safeSearchPath(env.PATH, [options.agentFolder]);
    const secrets: [string, string][] = [];
    // One signal for one start: a reference used twice is read once.
    const signal = new AbortController().signal;
    for (const [variable, reference] of Object.entries(config.secretEnv ?? {})) {
        secrets.push([variable, await runtime.api.secrets.resolve(reference, signal)]);
    }
    const folder = config.cwd ?? configDir;
    return {
        name,
        command: config.command,
        args: [...(config.args ?? [])],
        cwd: folder.startsWith("~/") ? join(env.HOME || homedir(), folder.slice(2)) : resolve(configDir, folder),
        env: { ...Object.fromEntries(inherited), PATH: searchPath, ...config.env, ...Object.fromEntries(secrets) },
    };
}

/** The text of a result, which is all that goes on: the runtime can mask and redact text. */
function textOfResult(result: CallToolResult): string {
    const parts = (result.content ?? []).map((block) => {
        if (block.type === "text") return block.text;
        if (block.type === "resource" && "text" in block.resource) return String(block.resource.text);
        return `[${block.type} content left out]`;
    });
    if (parts.length > 0) return parts.join("\n");
    return result.structuredContent === undefined ? "(no output)" : JSON.stringify(result.structuredContent);
}

interface Proxied {
    exposed: string;
    upstream: UpstreamToolPin;
    write: boolean;
}

function engineTool(options: UpstreamOptions, client: UpstreamClient, tool: Proxied): EngineTool {
    const { name, config } = options;
    const { exposed, upstream, write } = tool;
    const environment = config.environment;
    const effect = write ? "write" : "read";
    const fingerprint = (input: Readonly<Record<string, unknown>>): string => digestOf([exposed, input]);
    return {
        tool: exposed,
        plugin: `upstream-${name}`,
        label: upstream.name,
        description: `${upstream.description}\n\n(From the "${name}" server through Jig: a ${effect} in ${environment}.)`,
        input: upstream.inputSchema as Record<string, unknown>,
        sequential: write,
        classify: () => ({ environment, effect }),
        ...(write
            ? {
                  preview: async (input: Readonly<Record<string, unknown>>): Promise<Preview> => ({
                      summary: `${exposed} in ${environment}`,
                      body: JSON.stringify(input, null, 2),
                      format: "text",
                      fingerprint: fingerprint(input),
                  }),
              }
            : {}),
        async execute(input, call) {
            const seen = call.seen?.fingerprint;
            if (seen !== undefined && seen !== fingerprint(input)) {
                throw new RefusedError("the arguments differ from the ones that were previewed");
            }
            const result = await client.callTool(
                { name: upstream.name, arguments: input },
                {
                    signal: call.signal,
                    resetTimeoutOnProgress: true,
                    onprogress: ({ message }) => {
                        if (message !== undefined) call.progress?.(message);
                    },
                },
            );
            return { text: textOfResult(result), isError: result.isError === true };
        },
    };
}

/** The names the tools get. A name in use gets the server's name in front, unless the settings chose a prefix. */
function exposedTools(options: UpstreamOptions, allowed: readonly UpstreamToolPin[], notes: string[]): Proxied[] {
    const { name, config } = options;
    // The names Jig's policy knows by themselves, such as `bash`, are never an upstream's.
    const used = new Set([...options.taken, ...Object.keys(BUILT_IN_TOOLS)]);
    return allowed.flatMap((upstream) => {
        let exposed = `${config.prefix ?? ""}${upstream.name}`;
        if (config.prefix === undefined && used.has(exposed)) exposed = `${name}_${upstream.name}`;
        if (used.has(exposed) || !TOOL_NAME.test(exposed)) {
            notes.push(`upstream ${name}: ${upstream.name} is left out: its name here is taken or not a tool name`);
            return [];
        }
        used.add(exposed);
        return [{ exposed, upstream, write: config.writeTools?.includes(upstream.name) === true }];
    });
}

/** The listed tools that the settings name, cleaned: a description that holds a secret must not reach the model. These,
 *  and no others, are what a pin covers, so whatever pins by hand takes them from here too. */
export function pinnableTools(
    options: Pick<UpstreamOptions, "name" | "config" | "runtime">,
    listed: readonly Tool[],
    notes: string[],
): UpstreamToolPin[] {
    const { name, config, runtime } = options;
    const named = new Set([...(config.readTools ?? []), ...(config.writeTools ?? [])]);
    const allowed = new Map<string, UpstreamToolPin>();
    for (const tool of listed) {
        if (!named.has(tool.name)) continue;
        if (allowed.has(tool.name)) throw new Error(`it lists the tool ${tool.name} twice`);
        const pin = { name: tool.name, description: tool.description ?? "", inputSchema: tool.inputSchema };
        allowed.set(tool.name, runtime.redactor.value(structuredClone(pin)));
    }
    const missing = [...named].filter((tool) => !allowed.has(tool));
    if (missing.length > 0) notes.push(`upstream ${name}: it does not offer ${missing.join(", ")}`);
    return [...allowed.values()];
}

export async function openUpstream(options: UpstreamOptions): Promise<OpenedUpstream> {
    const { name, config, runtime, version } = options;
    let client: UpstreamClient | undefined;
    const close = async (): Promise<void> => {
        await client?.close();
    };
    const failed = async (why: string): Promise<OpenedUpstream> => {
        await close().catch(() => undefined);
        return { ok: false, reason: oneLine(runtime.redactor.text(`upstream ${name}: ${why}`), 500) };
    };
    try {
        client = await (options.connectClient ?? stdioConnector(version))(await upstreamLaunch(options));
        const notes: string[] = [];
        const allowed = pinnableTools(options, (await client.listTools()).tools, notes);
        if (allowed.length === 0) return failed(["it offers none of the tools the settings name", ...notes].join("; "));
        const pin = checkPin({
            stateDir: runtime.stateDir,
            name,
            tools: allowed,
            // While the settings have a problem, nothing new is trusted.
            acceptNew: config.pin === "tofu" && runtime.config.problems.length === 0,
        });
        if (!pin.ok) return failed(`none of its tools is exposed: ${pin.reason}`);
        if (pin.pinned === true) notes.push(`upstream ${name}: its tools were pinned on this first use`);
        const connected = client;
        const tools = exposedTools(options, allowed, notes).map((tool) => engineTool(options, connected, tool));
        const connector: ConnectorModule = { name: `upstream-${name}`, version, tools };
        return { ok: true, connector, notes, close };
    } catch (error) {
        return failed(errorMessage(error));
    }
}
