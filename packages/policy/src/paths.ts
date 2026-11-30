// Where Jig's configuration and state live, and how private files are written. Nothing here knows an agent: a caller that
// keeps `jig.json` somewhere of its own passes that folder in. State describes what an agent did, so folders are private
// to the user (0700) and files too (0600).
import { randomBytes } from "node:crypto";
import {
    chmodSync,
    closeSync,
    existsSync,
    fchmodSync,
    fsyncSync,
    lstatSync,
    mkdirSync,
    openSync,
    readdirSync,
    renameSync,
    rmdirSync,
    unlinkSync,
    writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

export const CONFIG_FILE_NAME = "jig.json";

type DirSource = "explicit" | "env" | "xdg";

/** Where a configuration file was looked for, and whether it is there. */
export interface ResolvedConfigFile {
    dir: string;
    file: string;
    /** `xdg` covers `XDG_CONFIG_HOME` and its default, `~/.config`. */
    source: DirSource | "fallback";
    exists: boolean;
}

function set(value: string | undefined): string | undefined {
    const trimmed = value?.trim();
    return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

function locate(env: NodeJS.ProcessEnv, explicitDir: string | undefined): { dir: string; source: DirSource } {
    const explicit = set(explicitDir);
    if (explicit !== undefined) return { dir: resolve(explicit), source: "explicit" };
    const named = set(env.JIG_CONFIG_DIR) ?? set(env.JIG_HOME);
    if (named !== undefined) return { dir: resolve(named), source: "env" };
    const xdg = env.XDG_CONFIG_HOME;
    // A relative `XDG_CONFIG_HOME` is ignored, as the XDG specification says.
    const base = xdg !== undefined && isAbsolute(xdg) ? xdg : join(homedir(), ".config");
    return { dir: join(base, "jig"), source: "xdg" };
}

/** The folder of `jig.json`: `explicitDir`, else `$JIG_CONFIG_DIR`, else `$JIG_HOME`, else
 *  `${XDG_CONFIG_HOME:-~/.config}/jig`. */
export function configDir(env: NodeJS.ProcessEnv = process.env, explicitDir?: string): string {
    return locate(env, explicitDir).dir;
}

export function configFile(dir: string): string {
    return join(dir, CONFIG_FILE_NAME);
}

/** The configuration file to read: the canonical one, else the first fallback folder that has one. When none exists, the
 *  canonical one with `exists: false`. */
export function resolveConfigFile(
    options: { explicitDir?: string; fallbackDirs?: readonly string[]; env?: NodeJS.ProcessEnv } = {},
): ResolvedConfigFile {
    const { dir, source } = locate(options.env ?? process.env, options.explicitDir);
    const file = configFile(dir);
    if (existsSync(file)) return { dir, file, source, exists: true };
    for (const fallback of options.fallbackDirs ?? []) {
        if (set(fallback) === undefined) continue;
        const folder = resolve(fallback);
        const other = configFile(folder);
        if (existsSync(other)) return { dir: folder, file: other, source: "fallback", exists: true };
    }
    return { dir, file, source, exists: false };
}

/** `$JIG_STATE_DIR`, else `${XDG_STATE_HOME:-~/.local/state}/jig`. A relative `XDG_STATE_HOME` is ignored. */
export function stateDir(env: NodeJS.ProcessEnv = process.env): string {
    const chosen = env.JIG_STATE_DIR;
    if (chosen !== undefined && chosen !== "") return resolve(chosen);
    const xdg = env.XDG_STATE_HOME;
    const base = xdg !== undefined && isAbsolute(xdg) ? xdg : join(homedir(), ".local", "state");
    return join(base, "jig");
}

/** Creates a folder with mode 0700 and tightens it when it already existed. */
export function privateFolder(dir: string): string {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    return dir;
}

/** A state folder, or a folder below it, created private. Each level below the state folder is tightened too. */
export function privateDirIn(baseStateDir: string, ...parts: string[]): string {
    let dir = privateFolder(baseStateDir);
    for (const part of parts) dir = privateFolder(join(dir, part));
    return dir;
}

/** `privateDirIn` for the state folder that `env` names. */
export function privateDir(env: NodeJS.ProcessEnv = process.env, ...parts: string[]): string {
    return privateDirIn(stateDir(env), ...parts);
}

/** Adds one line to a file, creating it private. The line is written with a single `write`, so lines from two processes
 *  that append at the same moment do not mix. */
export function appendPrivateLine(file: string, line: string): void {
    const fd = openSync(file, "a", 0o600);
    try {
        fchmodSync(fd, 0o600);
        writeSync(fd, line);
    } finally {
        closeSync(fd);
    }
}

function createSynced(file: string, data: string, sync: boolean): void {
    const bytes = Buffer.from(data, "utf8");
    const fd = openSync(file, "wx", 0o600);
    try {
        fchmodSync(fd, 0o600);
        let written = 0;
        while (written < bytes.length) written += writeSync(fd, bytes, written, bytes.length - written);
        if (sync) fsyncSync(fd);
    } finally {
        closeSync(fd);
    }
}

/** Creates a new private file. Fails when the file exists, so a caller can pick another name. */
export function createPrivateFile(file: string, data: string): void {
    createSynced(file, data, false);
}

/** Error codes of a file system or platform that cannot sync a folder. */
const NO_FOLDER_SYNC: ReadonlySet<string> = new Set(["EINVAL", "ENOTSUP", "EOPNOTSUPP", "EISDIR", "EPERM", "EACCES"]);

/** Syncs a folder, so a name just renamed in it survives a crash. Best effort where a folder cannot be synced. */
function syncFolder(dir: string): void {
    let fd: number | undefined;
    try {
        fd = openSync(dir, "r");
        fsyncSync(fd);
    } catch (error) {
        if (!NO_FOLDER_SYNC.has(String((error as NodeJS.ErrnoException).code))) throw error;
    } finally {
        if (fd !== undefined) closeSync(fd);
    }
}

/** Replaces a private file whole: a new temporary file is written and synced, renamed over the file, and the folder is
 *  synced. A reader, or a crash, sees the old text or the new, never a cut one. */
export function replacePrivateFile(file: string, data: string): void {
    const temp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    try {
        createSynced(temp, data, true);
        renameSync(temp, file);
    } catch (error) {
        try {
            unlinkSync(temp);
        } catch {
            // Never made, or already renamed.
        }
        throw error;
    }
    syncFolder(dirname(file));
}

/** Deletes the regular files directly in `dir` that were last changed more than `maxAgeDays` ago, and returns how many.
 *  Links are never followed. A missing folder counts as empty. */
export function removeOldFiles(dir: string, maxAgeDays: number, now: number = Date.now()): number {
    let names: string[];
    try {
        names = readdirSync(dir);
    } catch {
        return 0;
    }
    let deleted = 0;
    for (const name of names) {
        const file = join(dir, name);
        try {
            const stat = lstatSync(file);
            if (stat.isFile() && now - stat.mtimeMs > maxAgeDays * 24 * 60 * 60 * 1000) {
                unlinkSync(file);
                deleted++;
            }
        } catch {
            // Removed by someone else in the meantime.
        }
    }
    return deleted;
}

/** Removes a folder when it is empty. */
export function removeIfEmpty(dir: string): void {
    try {
        rmdirSync(dir);
    } catch {
        // Not empty, or already gone.
    }
}
