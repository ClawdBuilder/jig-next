// A Claude Code profile with Jig set up in it, as `jig setup claude-code` and the plugin's install leave it, for the
// launcher's tests here and the CLI's. Settings may be changed per test.
import { chmodSync, copyFileSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PLUGIN_ID } from "../src/plugin-install.ts";
import { mergeSettings } from "../src/settings.ts";
import { planFor } from "../src/setup.ts";

export const FAKE_CLAUDE = path.join(import.meta.dirname, "fixtures", "fake-claude.mjs");

/** Copies the fake `claude` into a test folder with mode 0700 so preflight's permission check does not depend on git's umask. */
export function installFakeClaude(dir: string): string {
    const target = path.join(dir, "fake-claude.mjs");
    copyFileSync(FAKE_CLAUDE, target);
    chmodSync(target, 0o700);
    return realpathSync(target);
}

/** Puts a 0700 `node` wrapper in a test folder so preflight's mode check does not fail on world-writable CI toolcaches. */
export function installNodeShim(dir: string): string {
    const bin = path.join(dir, "bin");
    mkdirSync(bin, { recursive: true, mode: 0o700 });
    const target = path.join(bin, "node");
    const quoted = `'${process.execPath.replaceAll("'", "'\\''")}'`;
    writeFileSync(target, `#!/bin/sh\nexec ${quoted} "$@"\n`, { mode: 0o700 });
    chmodSync(target, 0o700);
    return realpathSync(bin);
}

export interface ProfileInput {
    profile: string;
    home: string;
    configDir: string;
    stateDir: string;
    /** Changes the settings before they are written. */
    change?: (settings: Record<string, any>) => void;
    /** The fake's mode, in `fake-claude.json`. */
    mode?: string;
}

export function jigProfile(input: ProfileInput): string {
    const { profile, home, configDir, stateDir } = input;
    mkdirSync(profile, { recursive: true, mode: 0o700 });
    chmodSync(profile, 0o700);
    const env = { HOME: home, CLAUDE_CONFIG_DIR: profile, JIG_CONFIG_DIR: configDir, JIG_STATE_DIR: stateDir };
    const { plan } = planFor({ env, cwd: home, configDir, stateDir }, home);
    const settings = JSON.parse(mergeSettings(undefined, { ...plan.wants }).text) as Record<string, any>;
    settings.enabledPlugins = { [PLUGIN_ID]: true };
    input.change?.(settings);
    writeFileSync(path.join(profile, "settings.json"), JSON.stringify(settings, null, 2));
    fakeMode(profile, input.mode ?? "complete");
    return profile;
}

export function fakeMode(profile: string, mode: string): void {
    writeFileSync(path.join(profile, "fake-claude.json"), JSON.stringify({ mode }));
}
