// Jig's OpenCode plugin, bundled to `dist/jig-plugin.js` (OpenCode loads `.js` plugins, not `.mjs` ones). It may reach
// the policy engine and nothing heavier: `src/index.ts` never imports it or anything under `src/plugin/`, and the
// bundle holds no runtime, gateway or MCP code (`check-opencode.mjs`).
//
// The loader setup writes in OpenCode's plugins folder calls `createOpenCodePlugin` with the gateway's command. The
// default export finds it on its own: `$JIG_OPENCODE_GATEWAY`, else `jig-gateway.mjs` beside this file, run by
// `$JIG_OPENCODE_NODE`, else `node`.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { OpenCodePlugin } from "./plugin/opencode-types.ts";
import { createPlugin } from "./plugin/plugin.ts";
import type { OpenCodePluginOptions } from "./plugin/plugin.ts";

const SELF = fileURLToPath(import.meta.url);

const named = (value: string | undefined): string | undefined => {
    const text = value?.trim();
    return text === undefined || text === "" ? undefined : text;
};

export function createOpenCodePlugin(options: Partial<OpenCodePluginOptions> = {}): OpenCodePlugin {
    const env = options.env ?? process.env;
    const gatewayPath =
        options.gatewayPath ?? named(env.JIG_OPENCODE_GATEWAY) ?? join(dirname(SELF), "jig-gateway.mjs");
    const nodePath = options.nodePath ?? named(env.JIG_OPENCODE_NODE) ?? "node";
    return createPlugin({
        ...options,
        env,
        gatewayPath,
        nodePath,
        ownFiles: [SELF, gatewayPath, ...(options.ownFiles ?? [])],
    });
}

export default createOpenCodePlugin();
