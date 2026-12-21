// @clawdbuilder/jig-claude-code: Jig for Claude Code. Every public name is listed here; there is no `export *`, so
// adding to the surface is a line in this file.
export { createClaudeCodeAdapter } from "./adapter.ts";
export type { ClaudeCodeAdapterOptions } from "./adapter.ts";
export { MINIMUM_CLAUDE_CODE } from "./doctor.ts";
export { handleHook } from "./hook-runtime.ts";
export { LAUNCH_ENV_NAMES, parseClaudeLaunchSection, readClaudeLaunchSettings } from "./launch-config.ts";
export type { ClaudeLaunchSettings } from "./launch-config.ts";
export { managedProblems, MINIMUM_NODE } from "./launch-preflight.ts";
export {
    attestClaudeInit,
    createClaudeCodeLauncher,
    LAUNCH_PIN,
    LAUNCHER_AGENT,
    launchArgs,
    parseClaudeLine,
} from "./launcher.ts";
export type { ClaudeCodeLauncherOptions } from "./launcher.ts";
export type { HookOptions, HookResult } from "./hook-runtime.ts";
export type { ProgramRunner } from "./install.ts";
export { buildClaudePlan, GATEWAY_ALLOW_RULE } from "./plan.ts";
export {
    MARKETPLACE_NAME,
    PLUGIN_ID,
    PLUGIN_DIRECTORY,
    pluginInstallHint,
    pluginInstallSteps,
} from "./plugin-install.ts";
export type { PluginInstallSteps } from "./plugin-install.ts";
export type { ClaudePlan, ClaudePlanInput, ClaudeWants } from "./plan.ts";
export { claudeCodeProtectedPaths, claudeConfigDir, folderOption } from "./protected.ts";
export type { ClaudeProtectedInput } from "./protected.ts";
export { mergeSettings, SettingsError, unmergeSettings } from "./settings.ts";
export type { SettingsEntry, SettingsRecord } from "./settings.ts";
export { ADAPTER_VERSION, readSetupManifest } from "./setup.ts";
export {
    MAX_READ_BYTES,
    projectTranscripts,
    stateFileOf,
    subagentTranscripts,
    syncSession,
    USAGE_AGENT,
} from "./usage-sync.ts";
export type { SessionTranscripts, TranscriptSource, UsageSyncOptions } from "./usage-sync.ts";
export { parseMessages, readTranscript } from "./usage-transcript.ts";
export type { TranscriptMessage, TranscriptRead } from "./usage-transcript.ts";
export { SKILL_MARKER } from "./skills.ts";
export {
    askOutput,
    claudeDeclarations,
    cleanPostToolOutput,
    denyOutput,
    globFolder,
    isOutOfScope,
    parsePayload,
    replacementOutput,
    toolEventOf,
    translateOperation,
} from "./translate.ts";
export type { HookPayload, ToolEvent } from "./translate.ts";
