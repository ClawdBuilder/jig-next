// @clawdbuilder/jig-pi: Jig's adapter for Pi. It never loads Pi: it runs `pi --version` and reads and writes files.
// Every public name is listed here; there is no `export *`, so adding to the surface is a line in this file.
export { createPiAdapter } from "./adapter.ts";
export type { PiAdapterOptions } from "./adapter.ts";
export { npmVersionOf } from "./doctor.ts";
export type { SandboxProber } from "./doctor.ts";
export { compareVersions, detectPi, meetsMinimum, MINIMUM_PI, PI_AGENT_NAME } from "./install.ts";
export type { PiProgramRunner } from "./install.ts";
export { legacyJigConfigPaths, piAgentDir, piProtectedPaths } from "./paths.ts";
export type { PiProtectedInput } from "./paths.ts";
export {
    isJigLastInPackages,
    JIG_PI_PACKAGE,
    LEGACY_JIG_PACKAGE,
    listedJigSource,
    listedLegacyJigSource,
    mergePiSettings,
    PI_PACKAGE_SPEC,
    PiSettingsError,
    unmergePiSettings,
} from "./settings.ts";
export type { PiCreated, PiLocation, PiSettingsMerge } from "./settings.ts";
export { readPiSetupManifest } from "./setup.ts";
export { SKILL_MARKER } from "./skills.ts";
