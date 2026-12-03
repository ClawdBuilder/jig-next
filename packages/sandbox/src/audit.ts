// Stateless, re-runnable workspace guard audit: quarantines guarded paths that were absent before a command (or
// symlinks planted at guarded paths) and newly created nested `.git` / bare repositories inside writable roots.
// Uses `lstat` + `rename` into `<stateDir>/sandbox/removed/<counter>` (never following symlinks, never attacker-chosen
// filenames). Falls back to an `lstat`-only removal on `EXDEV`.
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, unlinkSync } from "node:fs";
import type { Dirent } from "node:fs";
import path from "node:path";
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

/** Looks for bare repository shapes (`HEAD` + `objects/` + `config`) created inside a writable root. */
function isBareRepo(folder: string): boolean {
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

/** Finds newly created `.git` entries or bare repos (up to depth 2) that were not in `knownGitEntries`. */
function findNewGitRepos(writableRoots: readonly string[], knownGitEntries: readonly string[]): string[] {
    const known = new Set(knownGitEntries);
    const created: string[] = [];
    const walk = (folder: string, depth: number): void => {
        let entries: Dirent[];
        try {
            entries = readdirSync(folder, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            const full = path.join(folder, entry.name);
            if (entry.name === ".git") {
                if (!known.has(full)) created.push(full);
                continue;
            }
            if (depth < 2 && entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules") {
                if (isBareRepo(full) && !known.has(full)) {
                    created.push(full);
                    continue;
                }
                walk(full, depth + 1);
            }
        }
    };
    for (const root of writableRoots) {
        if (existsSync(root)) walk(root, 0);
    }
    return created;
}

/** Audits writable roots for newly created guarded paths, guarded symlinks, or new nested git repositories. */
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
    for (const repo of findNewGitRepos(rules.writableRoots, rules.knownGitEntries)) {
        check(repo, "newly created nested git repository inside writable folder");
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
