// What only Claude Code has to protect: its logins, its settings and everything it loads and runs (hooks, plugins,
// skills, agents, commands, MCP servers), plus this plugin's own code. The policy engine protects what no agent owns.
// It runs inside the hook, so it reaches neither the network nor a child process.
import { homedir } from "node:os";
import { isAbsolute, join, posix, resolve, win32 } from "node:path";
import { guardedEntry, projectFoldersBelowHome, secretEntry } from "@clawdbuilder/jig-policy";
import type { ProtectedPath } from "@clawdbuilder/jig-policy";

export interface ClaudeProtectedInput {
    /** Claude Code's own folder, such as `~/.claude`. Not the folder of `jig.json`. */
    configDir: string;
    /** The folder this plugin runs from, when it is known. */
    pluginRoot?: string;
    /** The session's working folder. */
    cwd: string;
    home: string;
    /** Default: this process's platform. */
    platform?: NodeJS.Platform;
    /** Outer OS sandbox mode: ask paths cannot be answered through a mount, so they are guarded read-only. */
    outerSandbox?: boolean;
}

const trimmed = (value: string | undefined): string | undefined => value?.trim() || undefined;

/**
 * A folder as the plugin's `jig_config_dir` option or an environment variable gives it. Unset, blank and a placeholder
 * Claude Code left as it was all mean "not set": an empty path would otherwise be read as the working folder, which the
 * agent can write. `~` is the home folder.
 */
export function folderOption(value: string | undefined, home: string): string | undefined {
    const text = trimmed(value);
    if (text === undefined || /^\$\{[^}]*\}$/.test(text)) return undefined;
    return text === "~" || text.startsWith("~/") ? join(home, text.slice(2)) : text;
}

/** Claude Code's own folder: `$CLAUDE_CONFIG_DIR`, else `~/.claude`. */
export function claudeConfigDir(env: NodeJS.ProcessEnv, home: string = homedir()): string {
    const named = folderOption(env.CLAUDE_CONFIG_DIR, home);
    return named === undefined ? join(home, ".claude") : resolve(named);
}

const GUARDED = ["settings.json", "settings.local.json", "plugins", "hooks", ".claude.json"];
/** What Claude Code loads as instructions or code, and a person may well ask it to write: a write asks. */
const ASKS = ["skills", "agents", "commands"];
const PROJECT_GUARDED = [".mcp.json", ".claude/settings.json", ".claude/settings.local.json", ".claude/hooks"];
const MANAGED = ["managed-settings.json", "managed-settings.d", "managed-mcp.json"];
const MANAGED_DIRS: Partial<Record<NodeJS.Platform, string>> = {
    linux: "/etc/claude-code",
    darwin: "/Library/Application Support/ClaudeCode",
};
const PLUGIN_CODE = [".claude-plugin", "hooks", "dist"];

export function claudeCodeProtectedPaths(input: ClaudeProtectedInput): ProtectedPath[] {
    const { configDir, pluginRoot, cwd, home } = input;
    const platform = input.platform ?? process.platform;
    const paths = platform === "win32" ? win32 : posix;
    const under = (base: string, name: string): string => paths.join(base, ...name.split("/"));

    const guarded = (target: string, note: string): ProtectedPath => ({
        ...guardedEntry(target, note, home, platform),
        advice: "Ask the person to make this change themselves, outside Claude Code.",
    });
    const asking = (target: string): ProtectedPath =>
        input.outerSandbox === true
            ? {
                  ...guardedEntry(target, "Claude Code loads it", home, platform),
                  advice: "Ask the person to make this change themselves, outside the outer sandbox session.",
              }
            : {
                  ...guardedEntry(target, "Claude Code loads it", home, platform),
                  advice: "Ask the person to allow the change.",
                  ask: true,
              };

    const configDirs = [configDir];
    if (home !== "" && isAbsolute(home)) {
        const defaultDir = under(home, ".claude");
        if (defaultDir !== configDir) configDirs.push(defaultDir);
    }
    const own = configDirs.flatMap((dir) => [
        ...GUARDED.map((name) => guarded(under(dir, name), "Claude Code's settings and code")),
        secretEntry(under(dir, ".credentials.json"), "Claude Code's login", home, platform),
        ...ASKS.map((name) => asking(under(dir, name))),
    ]);
    const projects = projectFoldersBelowHome(cwd, home, platform).flatMap((folder) => [
        ...PROJECT_GUARDED.map((name) => guarded(under(folder, name), "it sets what Claude Code runs")),
        ...ASKS.map((name) => asking(under(folder, `.claude/${name}`))),
    ]);
    const user =
        home === "" || !isAbsolute(home) ? [] : [guarded(under(home, ".claude.json"), "Claude Code's settings")];
    const managedDir = MANAGED_DIRS[platform];
    const managed =
        managedDir === undefined
            ? []
            : MANAGED.map((name) => guarded(under(managedDir, name), "Claude Code's managed settings"));
    const plugin =
        pluginRoot === undefined || pluginRoot === ""
            ? []
            : PLUGIN_CODE.map((name) => guarded(under(pluginRoot, name), "Jig's own plugin"));
    return [...own, ...projects, ...user, ...managed, ...plugin];
}
