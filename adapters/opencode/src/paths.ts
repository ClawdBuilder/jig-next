// Where OpenCode keeps its files, and what of them has to be protected. OpenCode follows the XDG folders: its settings,
// plugins and skills in the config folder, its database and logins in the data folder, its service file and prompt
// history in the state folder.
import { homedir } from "node:os";
import { isAbsolute, join, posix, resolve, win32 } from "node:path";
import { guardedEntry, projectFoldersBelowHome, secretEntry } from "@clawdbuilder/jig-policy";
import type { ProtectedPath } from "@clawdbuilder/jig-policy";

export const expandTilde = (path: string, home: string): string =>
    path === "~" || path.startsWith("~/") ? join(home, path.slice(2)) : path;

/** A folder an environment variable names: unset and blank mean not set, and a leading `~` is the home folder. */
function named(value: string | undefined, home: string): string | undefined {
    const text = value?.trim();
    return text === undefined || text === "" ? undefined : resolve(expandTilde(text, home));
}

/** An XDG base folder: only an absolute one counts, as the XDG specification says. */
function xdg(value: string | undefined, fallback: string): string {
    return value !== undefined && isAbsolute(value) ? value : fallback;
}

/** OpenCode's config folder: `$OPENCODE_CONFIG_DIR`, else `$XDG_CONFIG_HOME/opencode`, else `~/.config/opencode`. */
export function opencodeConfigDir(env: NodeJS.ProcessEnv, home: string = homedir()): string {
    return named(env.OPENCODE_CONFIG_DIR, home) ?? join(xdg(env.XDG_CONFIG_HOME, join(home, ".config")), "opencode");
}

/** OpenCode's data folder (its database and logins): `$XDG_DATA_HOME/opencode`, else `~/.local/share/opencode`. */
export function opencodeDataDir(env: NodeJS.ProcessEnv, home: string = homedir()): string {
    return join(xdg(env.XDG_DATA_HOME, join(home, ".local", "share")), "opencode");
}

/** OpenCode's state folder: `$XDG_STATE_HOME/opencode`, else `~/.local/state/opencode`. */
export function opencodeStateDir(env: NodeJS.ProcessEnv, home: string = homedir()): string {
    return join(xdg(env.XDG_STATE_HOME, join(home, ".local", "state")), "opencode");
}

export interface OpenCodeProtectedInput {
    /** OpenCode's config folder, as `opencodeConfigDir` gives it. Not the folder of `jig.json`. */
    configDir: string;
    dataDir: string;
    stateDir: string;
    /** The session's working folder. */
    cwd: string;
    home: string;
    /** Default: this process's platform. */
    platform?: NodeJS.Platform;
    /** Where `$OPENCODE_DB` puts OpenCode's database, when it is set. */
    database?: string;
    /** The files of Jig's own plugin and gateway, when they are known. */
    ownFiles?: readonly string[];
}

/** Logins and the server's password: no reading and no writing. */
const DATA_SECRETS = ["opencode.db", "opencode.db-wal", "opencode.db-shm", "auth.json"];
const SERVICE = "service.json";
/** What decides which code OpenCode runs, where it sends its requests, and what it shows. */
const CONFIG_GUARDED = [
    "opencode.json",
    "opencode.jsonc",
    "cli.json",
    "tui.jsonc",
    "plugin",
    "plugins",
    "themes",
    "jig-sh",
];
/** A workspace's own settings and plugins, which OpenCode loads when it starts there. */
const PROJECT_GUARDED = ["opencode.json", "opencode.jsonc", ".opencode"];
/** What OpenCode loads as instructions, and a person may well ask it to write: a write asks. */
const ASKS = ["skills", "commands", "agents"];

/** What only OpenCode has to protect, to add to the policy engine's defaults. */
export function opencodeProtectedPaths(input: OpenCodeProtectedInput): ProtectedPath[] {
    const { configDir, dataDir, stateDir, cwd, home } = input;
    const platform = input.platform ?? process.platform;
    const paths = platform === "win32" ? win32 : posix;
    const secret = (target: string, note: string): ProtectedPath => secretEntry(target, note, home, platform);
    const guarded = (target: string, note: string): ProtectedPath => ({
        ...guardedEntry(target, note, home, platform),
        advice: "Ask the person to make this change themselves, outside OpenCode.",
    });
    const asking = (target: string): ProtectedPath => ({
        ...guardedEntry(target, "OpenCode loads it", home, platform),
        advice: "Ask the person to allow the change.",
        ask: true,
    });
    const database = input.database?.trim();
    const db =
        database === undefined || database === "" || !paths.isAbsolute(expandTilde(database, home))
            ? []
            : ["", "-wal", "-shm"].map((end) => secret(`${expandTilde(database, home)}${end}`, "OpenCode's database"));
    const folders = [...new Set([paths.resolve(cwd), ...projectFoldersBelowHome(cwd, home, platform)])];
    return [
        ...DATA_SECRETS.map((name) => secret(paths.join(dataDir, name), "OpenCode's logins and sessions")),
        secret(paths.join(stateDir, SERVICE), "OpenCode's server password"),
        secret(paths.join(configDir, SERVICE), "OpenCode's server password"),
        ...db,
        ...CONFIG_GUARDED.map((name) => guarded(paths.join(configDir, name), "OpenCode's settings and code")),
        guarded(paths.join(stateDir, "prompt-history.jsonl"), "OpenCode's prompt history"),
        ...folders.flatMap((folder) =>
            PROJECT_GUARDED.map((name) => guarded(paths.join(folder, name), "it sets what OpenCode runs")),
        ),
        ...ASKS.map((name) => asking(paths.join(configDir, name))),
        ...(input.ownFiles ?? []).filter((file) => file !== "").map((file) => guarded(file, "Jig's own plugin")),
    ];
}
