// Where Codex keeps its files. CODEX_HOME names the folder when it is usable; otherwise it is ~/.codex.
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

export const expandTilde = (path: string, home: string): string =>
    path === "~" || path.startsWith("~/") ? join(home, path.slice(2)) : path;

/** Codex's home folder: `$CODEX_HOME` when it is an absolute path or starts with `~/`, else `~/.codex`. */
export function codexHomeDir(env: NodeJS.ProcessEnv, home: string = homedir()): string {
    const named = env.CODEX_HOME?.trim();
    if (named === undefined || named === "") return join(home, ".codex");
    const expanded = expandTilde(named, home);
    return isAbsolute(expanded) ? resolve(expanded) : join(home, ".codex");
}
