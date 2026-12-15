// Jig's entry among OpenCode's MCP servers, and the ids of the gateway's tools. Setup writes the entry into
// `opencode.json`, and the plugin pins the same entry with `mcp.transform`, so that a workspace's settings cannot put
// another program under the name `jig`. Both build it here, from the same three facts.

/** The name of Jig's server among OpenCode's MCP servers, and the namespace of its tools. */
export const JIG_SERVER_NAME = "jig";

/** The tools the gateway bundle can list. `review` is listed only while the gateway's OS sandbox is active with a network
 *  that is not "open"; allowing a tool that is not listed changes nothing. */
export const GATEWAY_TOOLS: readonly string[] = ["jig", "pr", "release", "git", "logs", "jira", "workflow", "review"];

/** The ids OpenCode gives the gateway's tools: the server's name, `_`, the tool's. Exact: never a wildcard. */
export const gatewayToolIds = (): string[] => GATEWAY_TOOLS.map((tool) => `${JIG_SERVER_NAME}_${tool}`);

export interface JigServerInput {
    /** The Node program that runs the gateway. OpenCode's own program is not Node. */
    nodePath: string;
    /** The gateway bundle, `jig-gateway.mjs`. */
    gatewayPath: string;
    /** The folder of `jig.json`, when it was named rather than found. */
    configDir?: string;
}

export interface JigServerEntry {
    type: "local";
    command: string[];
    /** Jig's tools are called as tools, never from a codemode script, where no form could ask. */
    codemode: false;
}

/** The entry: the gateway over stdio, for OpenCode, with "Look in browser" showing the preview without buttons. */
export function jigServerEntry({ nodePath, gatewayPath, configDir }: JigServerInput): JigServerEntry {
    const named = configDir === undefined || configDir === "" ? [] : ["--config-dir", configDir];
    return {
        type: "local",
        command: [nodePath, gatewayPath, "--agent", "opencode", "--no-look-approval", ...named],
        codemode: false,
    };
}
