// @clawdbuilder/jig-codex: Jig's thin adapter for Codex. It never loads Codex, the gateway or the runtime: it runs
// `codex --version`, reads and writes files, and builds outer-session and headless-launch arguments. Every public name is
// listed here; there is no `export *`, and no network module is reached from this entry.
export { createCodexAdapter } from "./adapter.ts";
export type { CodexAdapterOptions } from "./adapter.ts";
export { CODEX_NO_HOOKS_INFO, doctor } from "./doctor.ts";
export type { SandboxProber } from "./doctor.ts";
export {
    CODEX_AGENT_NAME,
    compareVersions,
    detectCodex,
    findCodex,
    homeOf,
    meetsMinimum,
    MINIMUM_CODEX,
    runProgram,
} from "./install.ts";
export type { CodexFinding, CodexProgramRunner } from "./install.ts";
export {
    attestCodexInit,
    CODEX_LAUNCHER_AGENT,
    createCodexLauncher,
    LAUNCHER_AGENT,
    launchCodexArgs,
    parseCodexLine,
} from "./launcher.ts";
export type { CodexLauncherOptions, CodexSandboxProber } from "./launcher.ts";
export { buildCodexOuterArgs, prepareCodexOuterSession } from "./outer-session.ts";
export type {
    BuildCodexOuterArgsInput,
    CodexOuterSessionOptions,
    PreparedCodexOuterSession,
} from "./outer-session.ts";
export { codexHomeDir, expandTilde } from "./paths.ts";
export { codexProtectedPaths } from "./protected.ts";
export type { CodexLlmAuth, CodexProtectedInput } from "./protected.ts";
export {
    ADAPTER_VERSION,
    applySetup,
    CODEX_CONFIG_FILE,
    GATEWAY_BUNDLE,
    planSetup,
    readCodexSetupManifest,
    removeSetup,
} from "./setup.ts";
export type { SetupOptions } from "./setup.ts";
export { CODEX_SKILL_MARKER, SKILL_MARKER, syncSkillsInto } from "./skills.ts";
export {
    CODEX_MANAGED_BEGIN,
    CODEX_MANAGED_END,
    codexMcpBlock,
    codexMcpEntry,
    CodexSettingsError,
    inspectCodexConfig,
    mergeCodexConfig,
    tomlArray,
    tomlString,
    unmergeCodexConfig,
    validateCodexToml,
} from "./toml.ts";
export type { CodexConfigInspection, CodexConfigMerge, CodexMcpEntry } from "./toml.ts";
