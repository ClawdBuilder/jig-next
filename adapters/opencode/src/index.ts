// @clawdbuilder/jig-opencode: Jig's adapter for OpenCode. It never loads OpenCode, the gateway or the plugin: it runs
// `opencode --version` and reads and writes files. Every public name is listed here; there is no `export *`, so adding
// to the surface is a line in this file.
export { createOpenCodeAdapter } from "./adapter.ts";
export type { OpenCodeAdapterOptions } from "./adapter.ts";
export { AUTO_APPROVE, NO_SANDBOX } from "./doctor.ts";
export type { SandboxProber } from "./doctor.ts";
export { compareVersions, detectOpenCode, meetsMinimum, MINIMUM_OPENCODE, OPENCODE_AGENT_NAME } from "./install.ts";
export type { OpenCodeProgramRunner } from "./install.ts";
export { parseJsonc, stripJsonComments } from "./jsonc.ts";
export {
    isJigLoader,
    isJigShim,
    LOADER_MARKER,
    loaderBundle,
    loaderText,
    PLUGIN_FILE_NAME,
    PROXY_BUNDLE,
    SHIM_BUNDLE,
    SHIM_FILE_NAME,
    shimText,
} from "./loader.ts";
export type { LoaderInput } from "./loader.ts";
export { GATEWAY_TOOLS, gatewayToolIds, JIG_SERVER_NAME, jigServerEntry } from "./mcp-entry.ts";
export type { JigServerEntry, JigServerInput } from "./mcp-entry.ts";
export { opencodeConfigDir, opencodeDataDir, opencodeProtectedPaths, opencodeStateDir } from "./paths.ts";
export type { OpenCodeProtectedInput } from "./paths.ts";
export {
    denyRulesForJig,
    gatewayToolRules,
    jigServerOf,
    mergeOpenCodeConfig,
    OpenCodeSettingsError,
    unmergeOpenCodeConfig,
} from "./settings.ts";
export type {
    McpShape,
    OpenCodeApplied,
    OpenCodeConfigMerge,
    OpenCodeCreated,
    OpenCodeMergeInput,
    PermissionRule,
} from "./settings.ts";
export { GATEWAY_BUNDLE, isNpxCache, PLUGIN_BUNDLE, readOpenCodeSetupManifest } from "./setup.ts";
export { SKILL_MARKER } from "./skills.ts";
