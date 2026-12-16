// Stateless, re-runnable workspace guard audit: quarantines guarded paths that were absent before a command (or
// symlinks planted at guarded paths), newly created nested `.git` / bare repositories, and hooks/config placed inside
// worktree gitdirs. Uses `lstat` + `rename` into `<stateDir>/sandbox/removed/<counter>` (never following symlinks,
// never attacker-chosen filenames). Falls back to an `lstat`-only removal on `EXDEV`.
import { lstatSync, mkdirSync, readdirSync, renameSync, rmSync, unlinkSync } from "node:fs";
import path from "node:path";
import {
    canonicalPath,
    isKnownWorktreeTarget,
    listWorktreeGitDirs,
    parseGitDirs,
    scanGitEntries,
    worktreeGuardedPaths,
} from "./git-discovery.ts";
import type { AuditEntry, SandboxAuditReport, SandboxRules } from "./types.ts";

let counter = 0;

function quarantineDir(stateDir: string): string {
    const dir = path.join(stateDir, "sandbox", "removed");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
}

/** Removes a path without following symlinks (fallback when `rename` crosses filesystems). */
function removeWithoutFollowingLinks(target: string): void {
    const st = lstatSync(target);
    if (st.isSymbolicLink() || !st.isDirectory()) {
        unlinkSync(target);
        return;
    }
    for (const entry of readdirSync(target)) {
        removeWithoutFollowingLinks(path.join(target, entry));
    }
    rmSync(target, { recursive: true, force: true });
}

function quarantineEntry(target: string, stateDir: string, reason: string): AuditEntry | undefined {
    try {
        lstatSync(target);
    } catch {
        return undefined;
    }
    const dir = quarantineDir(stateDir);
    const dest = path.join(dir, `entry-${Date.now()}-${++counter}`);
    try {
        renameSync(target, dest);
        return { originalPath: target, quarantinedTo: dest, reason };
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "EXDEV") {
            removeWithoutFollowingLinks(target);
            return { originalPath: target, reason };
        }
        // Retry direct unlink/remove if rename failed for any other reason so planted code does not persist.
        try {
            removeWithoutFollowingLinks(target);
            return { originalPath: target, reason };
        } catch {
            return undefined;
        }
    }
}

/** Finds newly created `.git` entries and bare repositories; legitimate new worktree pointers are exempted. */
function findNewGitRepos(rules: SandboxRules): string[] {
    const known = new Set(rules.knownGitEntries);
    const created: string[] = [];
    scanGitEntries(
        rules.writableRoots,
        (repoRoot, dotGit) => {
            if (known.has(dotGit) || known.has(canonicalPath(dotGit))) return;
            let parsed: ReturnType<typeof parseGitDirs>;
            try {
                parsed = parseGitDirs(repoRoot, dotGit, lstatSync(dotGit));
            } catch {
                parsed = undefined;
            }
            if (parsed?.dotGitIsFile === true && isKnownWorktreeTarget(parsed.gitDir, rules.knownCommonDirs)) {
                return;
            }
            created.push(dotGit);
        },
        (folder) => {
            if (!known.has(folder) && !known.has(canonicalPath(folder))) created.push(folder);
        },
    );
    return created;
}

/** Audits writable roots for newly created guarded paths, guarded symlinks, nested repos and worktree gitdir guards. */
export function auditWorkspaceGuards(rules: SandboxRules, stateDir: string): SandboxAuditReport {
    const removed: AuditEntry[] = [];
    const seen = new Set<string>();

    const check = (target: string, reason: string): void => {
        if (seen.has(target)) return;
        seen.add(target);
        const entry = quarantineEntry(target, stateDir, reason);
        if (entry !== undefined) removed.push(entry);
    };

    for (const symlink of rules.symlinkGuarded) {
        check(symlink, "symlink at guarded path inside writable folder");
    }
    for (const absent of rules.absentGuarded) {
        check(absent, "newly created guarded path inside writable folder");
    }
    for (const repo of findNewGitRepos(rules)) {
        check(repo, "newly created nested git repository inside writable folder");
    }
    const existingGuarded = new Set(rules.existingGuarded);
    const symlinkGuarded = new Set(rules.symlinkGuarded);
    for (const common of rules.knownCommonDirs) {
        for (const worktreeDir of listWorktreeGitDirs(common)) {
            for (const guarded of worktreeGuardedPaths(worktreeDir)) {
                if (existingGuarded.has(guarded) || symlinkGuarded.has(guarded)) continue;
                try {
                    lstatSync(guarded);
                } catch {
                    continue;
                }
                check(guarded, "newly created guarded path in worktree gitdir");
            }
        }
    }
    return { removed };
}

/** One-line summary of quarantined entries for tool output or stderr. Empty when nothing was quarantined. */
export function formatAuditReport(report: SandboxAuditReport): string {
    if (report.removed.length === 0) return "";
    const lines = report.removed.map((entry) => {
        const where = entry.quarantinedTo === undefined ? "removed" : `moved to ${entry.quarantinedTo}`;
        return `[jig-sandbox] quarantined ${entry.originalPath} (${entry.reason}; ${where})`;
    });
    return lines.join("\n");
}
