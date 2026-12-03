// Jig's OpenCode plugin, bundled to `dist/jig-plugin.js` (OpenCode loads `.js` plugins, not `.mjs` ones). It may reach
// the policy engine and nothing heavier: `src/index.ts` never imports it or anything under `src/plugin/`, and the
// bundle holds no runtime, gateway or MCP code (`check-opencode.mjs`).
//
// The loader setup writes in OpenCode's plugins folder calls `createOpenCodePlugin` with the gateway's command and the
// sandbox shell. The default export finds them on its own: `$JIG_OPENCODE_GATEWAY`, else `jig-gateway.mjs` beside this
// file, run by `$JIG_OPENCODE_NODE`, else `node`; `$JIG_OPENCODE_SHIM`, else `jig-sh` in OpenCode's config folder.
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PROXY_BUNDLE, SHIM_BUNDLE, SHIM_FILE_NAME } from "./loader.ts";
import { opencodeConfigDir } from "./paths.ts";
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
    const home = options.home ?? (env.HOME || homedir());
    const shimPath =
        options.shimPath ?? named(env.JIG_OPENCODE_SHIM) ?? join(opencodeConfigDir(env, home), SHIM_FILE_NAME);
    const proxyPath = options.proxyPath ?? join(dirname(SELF), PROXY_BUNDLE);
    const shimBundle = join(dirname(SELF), SHIM_BUNDLE);
    return createPlugin({
        ...options,
        env,
        gatewayPath,
        nodePath,
        shimPath,
        proxyPath,
        ownFiles: [SELF, gatewayPath, shimPath, shimBundle, proxyPath, ...(options.ownFiles ?? [])],
    });
}

export default createOpenCodePlugin();
