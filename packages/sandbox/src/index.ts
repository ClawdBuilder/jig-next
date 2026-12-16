// The main entry of `@clawdbuilder/jig-sandbox`: the managed sandbox and everything it is built from. It imports no
// `node:http`, `node:https`, `node:net`, `node:tls`, `node:dns`, `node:dgram` or `node:http2`; the filtered-network proxy
// is `@clawdbuilder/jig-sandbox/proxy`. A policy-only plugin takes the narrower `@clawdbuilder/jig-sandbox/pure`.
export { auditWorkspaceGuards, formatAuditReport } from "./audit.ts";
export { HOST_SOCKET_VARS, isHostSocketVar, scrubSandboxEnv } from "./env.ts";
export type { ScrubEnvOptions } from "./env.ts";
export { buildLinuxBwrapArgs, bwrapSetupFailed, parseBwrapJsonStatus } from "./linux.ts";
export type { LinuxWrapOptions } from "./linux.ts";
export { buildMacosSandboxArgs, buildMacosSeatbeltProfile } from "./macos.ts";
export { effectiveNetworkMode } from "./mode.ts";
export type { MacosWrapOptions } from "./macos.ts";
export {
    canonicalPath,
    canWritePath,
    computeSandboxRules,
    detectWsl,
    findExistingGitEntries,
    findGitDirs,
    isInsideOrEqual,
    makeEarlyStateFolders,
    SANDBOX_HIDDEN_HOME,
    sandboxSecretPaths,
    wslDriveUserDirs,
} from "./paths.ts";
export type { GitDirs } from "./paths.ts";
export { probeSandbox, resolveSandboxProgram, supportsDisableUserns } from "./probe.ts";
export type { ProbeOptions } from "./probe.ts";
export {
    createSandbox,
    defaultInnerShell,
    explainSandboxBlock,
    stripTerminalCodes,
    tailBytes,
} from "./provider.ts";
export type { CreateSandboxOptions, ProxyLauncher } from "./provider.ts";
export { IN_SANDBOX_HOOK_SOCK, IN_SANDBOX_LLM_SOCK, IN_SANDBOX_MCP_SOCK, SHIM_SPEC_ENV } from "./types.ts";
export type {
    AuditEntry,
    ManagedSandbox,
    SandboxAuditReport,
    SandboxBackend,
    SandboxProbe,
    SandboxRules,
    SandboxRulesInput,
    SandboxShimSpec,
    ScrubbedEnv,
    StreamRunOptions,
    StreamRunResult,
} from "./types.ts";
