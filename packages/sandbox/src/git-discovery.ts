// Git, worktree and bare-repository discovery for the OS sandbox rules and workspace audit. No code runs here:
// discovery walks paths with `lstat`/`readdir` only, never spawning `git`, and every path is canonicalized before use.
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import type { Dirent, Stats } from "node:fs";
import path from "node:path";

/** Deepest directory level scanned below a writable root for nested repositories/worktrees. */
export const MAX_GIT_DISCOVERY_DEPTH = 6;

export interface GitDirs {
    readonly repoRoot: string;
    readonly gitDir: string;
    readonly commonDir: string;
    readonly dotGitIsFile: boolean;
}

/** What discovery found under one or more roots. */
export interface GitDiscovery {
    readonly gitDirs: readonly GitDirs[];
    /** Existing `.git` entries and bare-repository folders, absolute and sorted. */
    readonly knownGitEntries: readonly string[];
    /** Common git directories of every discovered repository, absolute and sorted. */
    readonly knownCommonDirs: readonly string[];
    /** Existing worktree metadata folders under any known `<commonDir>/worktrees/`. */
    readonly knownWorktreeGitDirs: readonly string[];
}

/** Resolves symlinks when the path exists, or resolves the deepest existing ancestor for an absent path. */
export function canonicalPath(target: string): string {
    const resolved = path.resolve(target);
    try {
        return realpathSync(resolved);
    } catch {
        const parent = path.dirname(resolved);
        if (parent === resolved) return resolved;
        return path.join(canonicalPath(parent), path.basename(resolved));
    }
}

/** True when `child` equals `parent` or sits strictly inside `parent`. */
export function isInsideOrEqual(child: string, parent: string): boolean {
    const rel = path.relative(parent, child);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** True when a folder itself is git metadata (a `.git` directory or another gitDir/worktree dir), not a checkout. */
export function isGitMetadataDir(folder: string): boolean {
    if (path.basename(folder) === ".git") return true;
    try {
        if (!lstatSync(path.join(folder, "HEAD")).isFile()) return false;
        if (existsSync(path.join(folder, "commondir"))) return true;
        return lstatSync(path.join(folder, "objects")).isDirectory();
    } catch {
        return false;
    }
}

/** True when `folder` looks like a bare repository (`HEAD` + `objects/` + `config`). */
export function isBareRepo(folder: string): boolean {
    try {
        return (
            lstatSync(path.join(folder, "HEAD")).isFile() &&
            lstatSync(path.join(folder, "objects")).isDirectory() &&
            lstatSync(path.join(folder, "config")).isFile()
        );
    } catch {
        return false;
    }
}

/** Parses one `.git` directory or `.git` pointer file into its repo root, git dir and common dir. */
export function parseGitDirs(repoRoot: string, dotGit: string, stat: Stats): GitDirs | undefined {
    if (stat.isDirectory()) {
        return { repoRoot, gitDir: dotGit, commonDir: dotGit, dotGitIsFile: false };
    }
    if (!stat.isFile()) return undefined;
    let raw: string;
    try {
        raw = readFileSync(dotGit, "utf8");
    } catch {
        return undefined;
    }
    const match = /^gitdir:\s*(.+)$/m.exec(raw);
    const given = match?.[1]?.trim();
    if (given === undefined || given === "" || given.includes("\0")) return undefined;
    const gitDir = canonicalPath(path.resolve(repoRoot, given));
    let commonDir = gitDir;
    try {
        const commonFile = path.join(gitDir, "commondir");
        if (existsSync(commonFile)) {
            const relCommon = readFileSync(commonFile, "utf8").trim();
            if (relCommon !== "") commonDir = canonicalPath(path.resolve(gitDir, relCommon));
        }
    } catch {
        // No commondir: the worktree's gitDir is its own common dir.
    }
    return { repoRoot, gitDir, commonDir, dotGitIsFile: true };
}

/** Finds `.git` at or above `folder` (stopping before `home` or `/`) without spawning `git`. */
export function findGitDirs(folder: string, home: string): GitDirs | undefined {
    let cur = canonicalPath(folder);
    const realHome = home === "" ? "" : canonicalPath(home);
    while (true) {
        if (cur === "/" || (realHome !== "" && cur === realHome)) return undefined;
        const dotGit = path.join(cur, ".git");
        try {
            const stat = lstatSync(dotGit);
            const parsed = parseGitDirs(cur, dotGit, stat);
            if (parsed !== undefined) return parsed;
            return undefined;
        } catch {
            // No `.git` here; walk up.
        }
        const up = path.dirname(cur);
        if (up === cur) return undefined;
        cur = up;
    }
}

/** Lists existing worktree metadata folders under `<commonDir>/worktrees/*`. */
export function listWorktreeGitDirs(commonDir: string): string[] {
    const root = path.join(commonDir, "worktrees");
    let entries: Dirent[];
    try {
        entries = readdirSync(root, { withFileTypes: true });
    } catch {
        return [];
    }
    return entries
        .filter((entry) => entry.isDirectory())
        .map((entry) => canonicalPath(path.join(root, entry.name)))
        .sort();
}

/** True when `target` is strictly inside `<common>/worktrees/` for a known common dir. */
export function isKnownWorktreeTarget(target: string, commonDirs: readonly string[]): boolean {
    const real = canonicalPath(target);
    return commonDirs.some((common) => {
        const worktrees = path.join(common, "worktrees");
        return real !== worktrees && isInsideOrEqual(real, worktrees);
    });
}

/** Walks a root recursively for `.git` entries and bare repositories, with bounded depth and skipped internals. */
export function scanGitEntries(
    roots: readonly string[],
    onDotGit: (repoRoot: string, dotGit: string) => void,
    onBareRepo: (folder: string) => void,
    maxDepth: number = MAX_GIT_DISCOVERY_DEPTH,
): void {
    const seen = new Set<string>();
    const walk = (folder: string, depth: number): void => {
        const real = canonicalPath(folder);
        if (seen.has(real)) return;
        seen.add(real);
        let entries: Dirent[];
        try {
            entries = readdirSync(real, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            const full = path.join(real, entry.name);
            if (entry.name === ".git") {
                onDotGit(real, full);
                continue;
            }
            if (!entry.isDirectory()) continue;
            if (entry.name === "node_modules") continue;
            if (entry.name.startsWith(".") && entry.name !== ".worktrees") continue;
            if (isBareRepo(full)) {
                onBareRepo(canonicalPath(full));
                continue;
            }
            if (depth < maxDepth) walk(full, depth + 1);
        }
    };
    for (const root of roots) {
        if (!existsSync(root)) continue;
        try {
            if (isGitMetadataDir(root)) continue;
            if (lstatSync(root).isDirectory()) {
                if (isBareRepo(root)) {
                    onBareRepo(canonicalPath(root));
                    continue;
                }
                walk(root, 0);
            }
        } catch {
            // A missing or unreadable root has nothing to discover.
        }
    }
}

/** Discovers repositories, nested repositories, worktrees and bare repositories under the given roots. */
export function discoverGitRepos(roots: readonly string[], home: string): GitDiscovery {
    const gitDirs = new Map<string, GitDirs>();
    const knownEntries = new Set<string>();
    const addGit = (git: GitDirs): void => {
        const key = `${git.repoRoot}\0${git.gitDir}\0${git.commonDir}\0${git.dotGitIsFile ? "file" : "dir"}`;
        gitDirs.set(key, git);
    };
    for (const root of roots) {
        const own = findGitDirs(root, home);
        if (own !== undefined) addGit(own);
    }
    scanGitEntries(
        roots,
        (repoRoot, dotGit) => {
            knownEntries.add(dotGit);
            try {
                const parsed = parseGitDirs(repoRoot, dotGit, lstatSync(dotGit));
                if (parsed !== undefined) addGit(parsed);
            } catch {
                // A broken `.git` entry stays in the baseline but adds no guards.
            }
        },
        (folder) => {
            knownEntries.add(folder);
            addGit({ repoRoot: folder, gitDir: folder, commonDir: folder, dotGitIsFile: false });
        },
    );
    const commonDirs = [...new Set([...gitDirs.values()].map((git) => canonicalPath(git.commonDir)))].sort();
    const worktrees = new Set<string>();
    for (const common of commonDirs) {
        for (const dir of listWorktreeGitDirs(common)) worktrees.add(dir);
    }
    return {
        gitDirs: [...gitDirs.values()].sort((a, b) => a.gitDir.localeCompare(b.gitDir)),
        knownGitEntries: [...knownEntries].sort(),
        knownCommonDirs: commonDirs,
        knownWorktreeGitDirs: [...worktrees].sort(),
    };
}

/** Recursive bounded baseline of `.git` entries and bare repositories under the roots. */
export function findExistingGitEntries(roots: readonly string[]): string[] {
    const found = new Set<string>();
    scanGitEntries(
        roots,
        (_repoRoot, dotGit) => found.add(dotGit),
        (folder) => found.add(folder),
    );
    return [...found].sort();
}

/** Guarded paths for one git directory (standard `.git`, worktree gitdir/commondir and submodule gitdirs). */
export function gitGuardedPaths(git: GitDirs, sessionWorktree = false): string[] {
    const paths = [
        path.join(git.gitDir, "hooks"),
        path.join(git.gitDir, "config"),
        path.join(git.gitDir, "config.worktree"),
        path.join(git.gitDir, "info", "attributes"),
        path.join(git.commonDir, "hooks"),
        path.join(git.commonDir, "config"),
        path.join(git.commonDir, "info", "attributes"),
    ];
    if (git.dotGitIsFile) {
        paths.push(
            path.join(git.repoRoot, ".git"),
            path.join(git.gitDir, "commondir"),
            path.join(git.gitDir, "gitdir"),
        );
    }
    if (sessionWorktree) {
        paths.push(path.join(git.commonDir, "HEAD"), path.join(git.commonDir, "index"));
    }
    const modulesDir = path.join(git.commonDir, "modules");
    try {
        for (const entry of readdirSync(modulesDir, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            const mod = path.join(modulesDir, entry.name);
            paths.push(
                path.join(mod, "hooks"),
                path.join(mod, "config"),
                path.join(mod, "config.worktree"),
                path.join(mod, "info", "attributes"),
            );
        }
    } catch {
        // No submodules.
    }
    return paths;
}

/** Guarded paths inside one worktree metadata gitdir (`<commonDir>/worktrees/<name>`). */
export function worktreeGuardedPaths(worktreeDir: string): string[] {
    return [
        path.join(worktreeDir, "hooks"),
        path.join(worktreeDir, "config"),
        path.join(worktreeDir, "config.worktree"),
        path.join(worktreeDir, "info", "attributes"),
        path.join(worktreeDir, "commondir"),
        path.join(worktreeDir, "gitdir"),
    ];
}
